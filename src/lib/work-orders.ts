import { randomUUID } from 'crypto';
import { Resend } from 'resend';
import { FROM_EMAIL } from '@/lib/email';
import { canTransition } from '@/lib/status-transitions';
import type { SupabaseClient } from '@supabase/supabase-js';

const resend = process.env.RESEND_API_KEY ? new Resend(process.env.RESEND_API_KEY) : null;

export class WorkOrderError extends Error {
  constructor(message: string, public httpStatus: number) {
    super(message);
    this.name = 'WorkOrderError';
  }
}

export interface CreateWorkOrderParams {
  orgId: string;
  violationId: string;
  contractorName: string;
  contractorEmail: string;
  contractorPhone?: string | null;
  dueDate?: string | null;
  notes?: string | null;
  /** profiles.id of the assigning user; null for non-session surfaces (Slack) */
  createdBy?: string | null;
}

export interface CreateWorkOrderResult {
  workOrder: Record<string, unknown> & { id: string };
  token: string;
  magicLink: string;
  /** null = email accepted by Resend; otherwise why it failed */
  emailError: string | null;
  violation: {
    notice_id: string | null;
    infraction_address: string | null;
    abatement_deadline: string | null;
    total_fines: number | null;
  };
}

/**
 * Create a work order + contractor magic-link token, upsert the contractor
 * registry, advance the violation to ASSIGNED, and email the contractor.
 * Surface-agnostic: called by the web route (after session auth) and the
 * Slack assign-contractor flow. `client` must be an admin (service-role)
 * client; callers are responsible for authorization.
 */
export async function createWorkOrderWithToken(
  client: SupabaseClient,
  params: CreateWorkOrderParams,
): Promise<CreateWorkOrderResult> {
  const {
    orgId, violationId, contractorName, contractorEmail,
    contractorPhone = null, dueDate = null, notes = null, createdBy = null,
  } = params;

  const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  if (!emailRegex.test(contractorEmail)) {
    throw new WorkOrderError('Invalid email format', 400);
  }

  const { data: violation, error: violationError } = await client
    .from('violations')
    .select('id, status, notice_id, infraction_address, abatement_deadline, total_fines')
    .eq('id', violationId)
    .eq('org_id', orgId)
    .single();

  if (violationError || !violation) {
    throw new WorkOrderError('Violation not found', 404);
  }

  const assignableStatuses = ['PARSED', 'ASSIGNED', 'IN_PROGRESS'];
  if (!assignableStatuses.includes(violation.status)) {
    throw new WorkOrderError(
      `Cannot assign work order. Violation status is ${violation.status}. Must be PARSED, ASSIGNED, or IN_PROGRESS.`,
      409,
    );
  }

  const token = randomUUID();
  const expiresAt = new Date();
  expiresAt.setDate(expiresAt.getDate() + 30);

  // Upsert contractor registry (feeds the dropdowns on both surfaces)
  const { data: existingContractor } = await client
    .from('contractors')
    .select('id, total_assignments')
    .eq('org_id', orgId)
    .eq('email', contractorEmail)
    .maybeSingle();

  if (existingContractor) {
    await client
      .from('contractors')
      .update({
        name: contractorName,
        phone: contractorPhone,
        last_assigned_at: new Date().toISOString(),
        total_assignments: (existingContractor.total_assignments || 0) + 1,
        active: true,
      })
      .eq('id', existingContractor.id);
  } else {
    await client
      .from('contractors')
      .insert({
        org_id: orgId,
        email: contractorEmail,
        name: contractorName,
        phone: contractorPhone,
        last_assigned_at: new Date().toISOString(),
        total_assignments: 1,
        active: true,
      });
  }

  await client.from('contacts').upsert({
    org_id: orgId,
    full_name: contractorName,
    email: contractorEmail,
    phone: contractorPhone,
    category: 'CONTRACTOR',
  }, { onConflict: 'org_id,email' });

  const { data: workOrder, error: workOrderError } = await client
    .from('work_orders')
    .insert({
      org_id: orgId,
      violation_id: violationId,
      contractor_name: contractorName,
      contractor_email: contractorEmail,
      contractor_phone: contractorPhone,
      status: 'ASSIGNED',
      due_date: dueDate,
      notes,
    })
    .select()
    .single();

  if (workOrderError || !workOrder) {
    throw new WorkOrderError(`Failed to create work order: ${workOrderError?.message}`, 500);
  }

  const { data: contractorToken, error: tokenError } = await client
    .from('contractor_tokens')
    .insert({
      org_id: orgId,
      work_order_id: workOrder.id,
      token,
      contractor_name: contractorName,
      contractor_email: contractorEmail,
      contractor_phone: contractorPhone,
      expires_at: expiresAt.toISOString(),
      created_by: createdBy,
    })
    .select()
    .single();

  if (tokenError || !contractorToken) {
    await client.from('work_orders').delete().eq('id', workOrder.id);
    throw new WorkOrderError(`Failed to create contractor token: ${tokenError?.message}`, 500);
  }

  if (violation.status === 'PARSED' && canTransition('PARSED', 'ASSIGNED')) {
    await client
      .from('violations')
      .update({ status: 'ASSIGNED' })
      .eq('id', violationId);
  }

  const appUrl = process.env.NEXT_PUBLIC_APP_URL || 'https://yoke.nexark.ai';
  const magicLink = `${appUrl}/contractor/${token}`;

  // Resend's SDK reports failures in the RETURN VALUE ({ data, error }), it
  // does not throw — ignoring the result makes bounced/rejected sends
  // invisible. Capture and surface instead.
  let emailError: string | null = null;
  try {
    if (resend) {
      const { error: sendError } = await resend.emails.send({
        from: FROM_EMAIL,
        to: contractorEmail,
        subject: `Work Order Assignment - ${violation.infraction_address || violation.notice_id}`,
        html: `
          <div style="font-family: system-ui, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px;">
            <h2 style="color: #1f2937; margin-bottom: 16px;">New Work Order Assignment</h2>
            <p>Hi ${contractorName},</p>
            <p>You've been assigned a work order for a DOB violation:</p>

            <div style="background: #f3f4f6; padding: 16px; border-radius: 8px; margin: 16px 0;">
              <p style="margin: 4px 0;"><strong>Address:</strong> ${violation.infraction_address || 'TBD'}</p>
              <p style="margin: 4px 0;"><strong>Notice ID:</strong> ${violation.notice_id || 'Pending'}</p>
              <p style="margin: 4px 0;"><strong>Deadline:</strong> ${violation.abatement_deadline || 'TBD'}</p>
              <p style="margin: 4px 0;"><strong>Total Fines:</strong> ${violation.total_fines ? `$${violation.total_fines.toLocaleString()}` : 'TBD'}</p>
              ${notes ? `<p style="margin: 4px 0;"><strong>Notes:</strong> ${notes}</p>` : ''}
            </div>

            <p><strong>What you need to do:</strong></p>
            <ol style="line-height: 1.6;">
              <li>Click the button below to view your assignment</li>
              <li>Review each violation item and the inspector reference photos</li>
              <li>Take BEFORE photos of each issue</li>
              <li>Complete the repairs</li>
              <li>Take AFTER photos of each completed repair</li>
            </ol>

            <div style="margin: 24px 0;">
              <a href="${magicLink}"
                 style="display: inline-block; background: #2563eb; color: white; padding: 12px 24px;
                        border-radius: 6px; text-decoration: none; font-weight: 600;">
                View Assignment & Upload Photos
              </a>
            </div>

            <p style="color: #6b7280; font-size: 14px;">
              This link is personal to you and expires in 30 days.
            </p>

            <p style="color: #6b7280; font-size: 14px; margin-top: 24px; padding-top: 16px; border-top: 1px solid #e5e7eb;">
              Yoke Management Partners
            </p>
          </div>
        `,
      });
      if (sendError) {
        emailError = sendError.message || sendError.name || 'unknown Resend error';
        console.error('Work-order email rejected by Resend:', sendError);
      }
    } else {
      emailError = 'RESEND_API_KEY not configured';
    }
  } catch (thrown) {
    // Don't fail the assignment if email fails — log and surface
    emailError = thrown instanceof Error ? thrown.message : 'email send threw';
    console.error('Email send failed:', thrown);
  }

  return {
    workOrder,
    token,
    magicLink,
    emailError,
    violation: {
      notice_id: violation.notice_id,
      infraction_address: violation.infraction_address,
      abatement_deadline: violation.abatement_deadline,
      total_fines: violation.total_fines,
    },
  };
}
