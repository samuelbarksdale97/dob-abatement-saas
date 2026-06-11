import { NextRequest, NextResponse } from 'next/server';
import { verifySlackSignature } from '@/lib/slack/verify';
import {
  extractNoiFiles,
  NOI_UPLOAD_MODAL_CALLBACK_ID,
} from '@/lib/slack/payload';
import {
  ASSIGN_CONTRACTOR_ACTION_ID,
  ASSIGN_CONTRACTOR_MODAL_CALLBACK_ID,
  CONTRACTOR_SELECT_ACTION_ID,
  CONTRACTOR_CHANGE_ACTION_ID,
  GENERATE_REPORT_ACTION_ID,
  MARK_SUBMITTED_ACTION_ID,
  UPLOAD_NOI_HOME_ACTION_ID,
  SUBMISSION_REVIEW_MODAL_CALLBACK_ID,
  MARK_SUBMITTED_MODAL_CALLBACK_ID,
  buildAssignContractorModal,
  buildSubmissionReviewModal,
  buildMarkSubmittedModal,
  buildNoiUploadModal,
  type ContractorOption,
} from '@/lib/slack/blocks';
import { getSlackClient } from '@/lib/slack/client';
import { createAdminClient } from '@/lib/supabase/server';
import { inngest } from '@/inngest/client';

/**
 * Interactivity endpoint — view_submission and block_actions payloads.
 * 3-second ack window applies: anything slow is handed to Inngest.
 */
export async function POST(request: NextRequest) {
  const rawBody = await request.text();
  const valid = verifySlackSignature(
    process.env.SLACK_SIGNING_SECRET ?? '',
    rawBody,
    request.headers.get('x-slack-request-timestamp'),
    request.headers.get('x-slack-signature'),
  );
  if (!valid) {
    return NextResponse.json({ error: 'invalid signature' }, { status: 401 });
  }

  const payloadRaw = new URLSearchParams(rawBody).get('payload');
  if (!payloadRaw) return new NextResponse('', { status: 200 });

  const payload = JSON.parse(payloadRaw);

  if (payload.type === 'view_submission') {
    if (payload.view?.callback_id === NOI_UPLOAD_MODAL_CALLBACK_ID) {
      return handleNoiUploadSubmission(payload);
    }
    if (payload.view?.callback_id === ASSIGN_CONTRACTOR_MODAL_CALLBACK_ID) {
      return handleAssignContractorSubmission(payload);
    }
    if (payload.view?.callback_id === SUBMISSION_REVIEW_MODAL_CALLBACK_ID) {
      return handleSubmissionReviewSubmission(payload);
    }
    if (payload.view?.callback_id === MARK_SUBMITTED_MODAL_CALLBACK_ID) {
      return handleMarkSubmittedSubmission(payload);
    }
  }

  if (payload.type === 'block_actions') {
    const action = payload.actions?.[0];
    if (action?.action_id === ASSIGN_CONTRACTOR_ACTION_ID) {
      return handleAssignContractorButton(payload, action);
    }
    if (action?.action_id === CONTRACTOR_SELECT_ACTION_ID) {
      return handleContractorSelected(payload, action);
    }
    if (action?.action_id === CONTRACTOR_CHANGE_ACTION_ID) {
      return handleContractorChange(payload);
    }
    if (action?.action_id === GENERATE_REPORT_ACTION_ID) {
      return handleGenerateReportButton(payload, action);
    }
    if (action?.action_id === MARK_SUBMITTED_ACTION_ID) {
      return handleMarkSubmittedButton(payload, action);
    }
    if (action?.action_id === UPLOAD_NOI_HOME_ACTION_ID) {
      // App Home has no channel context — results go to the team progress
      // channel (or DM the user if none is configured).
      try {
        await getSlackClient().views.open({
          trigger_id: payload.trigger_id,
          view: buildNoiUploadModal(JSON.stringify({
            channelId: process.env.SLACK_DEFAULT_CHANNEL ?? payload.user?.id,
            userId: payload.user?.id,
          })),
        });
      } catch (error) {
        // Expired/used trigger_id (e.g. ack arrived late) — log, don't 500
        console.error('App Home upload modal open failed:', error);
      }
      return new NextResponse('', { status: 200 });
    }
  }

  // Acknowledge anything we don't handle yet.
  return new NextResponse('', { status: 200 });
}

async function handleNoiUploadSubmission(payload: {
  view: { private_metadata?: string };
  user?: { id: string };
  team?: { id: string };
}) {
  const files = extractNoiFiles(payload.view);
  if (files.length === 0) {
    return NextResponse.json({
      response_action: 'errors',
      errors: { noi_file_block: 'Please attach a PDF before submitting.' },
    });
  }

  let meta: { channelId?: string; userId?: string } = {};
  try {
    meta = JSON.parse(payload.view.private_metadata || '{}');
  } catch {
    // fall through with empty metadata; DM fallback below
  }

  await inngest.send({
    name: 'slack/noi.uploaded',
    data: {
      file: files[0],
      channelId: meta.channelId ?? payload.user?.id, // fall back to DM-ing the user
      slackUserId: meta.userId ?? payload.user?.id,
      teamId: payload.team?.id,
    },
  });

  // Empty 200 closes the modal; progress is posted to the channel.
  return new NextResponse('', { status: 200 });
}

async function handleAssignContractorButton(
  payload: {
    trigger_id: string;
    channel?: { id?: string };
    user?: { id?: string };
  },
  action: { value?: string },
) {
  const violationId = action.value;
  if (!violationId) return new NextResponse('', { status: 200 });

  const supabase = createAdminClient();
  const orgId = process.env.SLACK_ORG_ID;

  const [{ data: violation }, { data: contractors }] = await Promise.all([
    supabase
      .from('violations')
      .select('notice_id, infraction_address')
      .eq('id', violationId)
      .single(),
    supabase
      .from('contractors')
      .select('name, email, phone')
      .eq('org_id', orgId)
      .eq('active', true)
      .order('last_assigned_at', { ascending: false })
      .limit(50),
  ]);

  const label =
    violation?.infraction_address ?? violation?.notice_id ?? 'this violation';

  await getSlackClient().views.open({
    trigger_id: payload.trigger_id,
    view: buildAssignContractorModal(
      contractors ?? [],
      label,
      JSON.stringify({
        violationId,
        channelId: payload.channel?.id,
        userId: payload.user?.id,
      }),
    ),
  });

  return new NextResponse('', { status: 200 });
}

interface ModalViewState {
  id: string;
  private_metadata?: string;
  state?: {
    values?: Record<string, Record<string, {
      selected_option?: { value?: string };
      selected_date?: string;
      value?: string;
    }>>;
  };
}

function readDueDateAndNotes(view: ModalViewState) {
  const values = view.state?.values ?? {};
  return {
    initialDueDate: values.due_date_block?.due_date?.selected_date ?? null,
    initialNotes: values.notes_block?.notes?.value ?? null,
  };
}

/**
 * Existing contractor picked in the modal — collapse the chooser and the
 * new-contractor fields into a confirmation row, carrying over anything
 * already typed into due date / notes. The pick is stashed in
 * private_metadata so submission doesn't depend on the removed blocks.
 */
async function handleContractorSelected(
  payload: { view: ModalViewState },
  action: { selected_option?: { value?: string } },
) {
  const raw = action.selected_option?.value;
  if (!raw) return new NextResponse('', { status: 200 });

  let selected: ContractorOption;
  try {
    selected = JSON.parse(raw);
  } catch {
    return new NextResponse('', { status: 200 });
  }

  let meta: Record<string, unknown> = {};
  try {
    meta = JSON.parse(payload.view.private_metadata || '{}');
  } catch { /* keep empty */ }
  meta.selected = selected;

  const violationLabel = await violationLabelFor(meta.violationId as string | undefined);

  await getSlackClient().views.update({
    view_id: payload.view.id,
    view: buildAssignContractorModal([], violationLabel, JSON.stringify(meta), {
      selected,
      ...readDueDateAndNotes(payload.view),
    }),
  });
  return new NextResponse('', { status: 200 });
}

/** "Change" tapped — restore the full chooser modal. */
async function handleContractorChange(payload: { view: ModalViewState }) {
  let meta: Record<string, unknown> = {};
  try {
    meta = JSON.parse(payload.view.private_metadata || '{}');
  } catch { /* keep empty */ }
  delete meta.selected;

  const supabase = createAdminClient();
  const [violationLabel, { data: contractors }] = await Promise.all([
    violationLabelFor(meta.violationId as string | undefined),
    supabase
      .from('contractors')
      .select('name, email, phone')
      .eq('org_id', process.env.SLACK_ORG_ID)
      .eq('active', true)
      .order('last_assigned_at', { ascending: false })
      .limit(50),
  ]);

  await getSlackClient().views.update({
    view_id: payload.view.id,
    view: buildAssignContractorModal(contractors ?? [], violationLabel, JSON.stringify(meta), {
      ...readDueDateAndNotes(payload.view),
    }),
  });
  return new NextResponse('', { status: 200 });
}

/** Generate-report button → review checkpoint modal (mirrors web dialog). */
async function handleGenerateReportButton(
  payload: { trigger_id: string; channel?: { id?: string } },
  action: { value?: string },
) {
  const violationId = action.value;
  if (!violationId) return new NextResponse('', { status: 200 });

  const supabase = createAdminClient();
  const orgId = process.env.SLACK_ORG_ID;

  const [{ data: violation }, { data: items }, { data: afterPhotos }, { data: org }, { data: owner }] =
    await Promise.all([
      supabase
        .from('violations')
        .select('notice_id, infraction_address')
        .eq('id', violationId)
        .single(),
      supabase.from('violation_items').select('id').eq('violation_id', violationId),
      supabase
        .from('photos')
        .select('violation_item_id')
        .eq('violation_id', violationId)
        .eq('photo_type', 'AFTER'),
      supabase.from('organizations').select('name, settings').eq('id', orgId).single(),
      supabase
        .from('profiles')
        .select('full_name, email, phone')
        .eq('org_id', orgId)
        .eq('role', 'OWNER')
        .limit(1)
        .maybeSingle(),
    ]);

  await getSlackClient().views.open({
    trigger_id: payload.trigger_id,
    view: buildSubmissionReviewModal({
      violationLabel: violation?.infraction_address ?? violation?.notice_id ?? 'this violation',
      noiNumber: violation?.notice_id ?? 'N/A',
      itemCount: items?.length ?? 0,
      itemsWithAfter: new Set((afterPhotos ?? []).map((p) => p.violation_item_id)).size,
      contact: {
        name: owner?.full_name || 'Property Manager',
        company: org?.name || '',
        email: ((org?.settings as Record<string, unknown>)?.submission_contact_email as string) || owner?.email || '',
        phone: owner?.phone ?? null,
      },
      privateMetadata: JSON.stringify({ violationId, channelId: payload.channel?.id }),
    }),
  });
  return new NextResponse('', { status: 200 });
}

/** Review modal submitted → hand off to Inngest for generation + delivery. */
async function handleSubmissionReviewSubmission(payload: {
  view: ModalViewState;
  user?: { id?: string };
}) {
  const values = payload.view.state?.values ?? {};
  const get = (block: string, action: string) => values[block]?.[action]?.value?.trim();

  const contact = {
    name: get('contact_name_block', 'contact_name') ?? '',
    company: get('contact_company_block', 'contact_company') ?? '',
    email: get('contact_email_block', 'contact_email') ?? '',
    phone: get('contact_phone_block', 'contact_phone') || null,
  };
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contact.email)) {
    return NextResponse.json({
      response_action: 'errors',
      errors: { contact_email_block: 'That email address doesn’t look valid.' },
    });
  }

  let meta: { violationId?: string; channelId?: string } = {};
  try {
    meta = JSON.parse(payload.view.private_metadata || '{}');
  } catch { /* handled below */ }
  if (!meta.violationId) {
    return NextResponse.json({
      response_action: 'errors',
      errors: { contact_name_block: 'Lost track of the violation — reopen from the progress message.' },
    });
  }

  await inngest.send({
    name: 'slack/submission.generate',
    data: {
      violationId: meta.violationId,
      channelId: meta.channelId ?? payload.user?.id,
      contact,
    },
  });
  return new NextResponse('', { status: 200 });
}

/** Mark-as-submitted button → confirmation-number modal. */
async function handleMarkSubmittedButton(
  payload: { trigger_id: string; channel?: { id?: string } },
  action: { value?: string },
) {
  let ref: { violationId?: string; pdfPath?: string } = {};
  try {
    ref = JSON.parse(action.value || '{}');
  } catch { /* fall through */ }
  if (!ref.violationId) return new NextResponse('', { status: 200 });

  const label = await violationLabelFor(ref.violationId);
  await getSlackClient().views.open({
    trigger_id: payload.trigger_id,
    view: buildMarkSubmittedModal(
      label,
      JSON.stringify({ ...ref, channelId: payload.channel?.id }),
    ),
  });
  return new NextResponse('', { status: 200 });
}

/**
 * Mark-submitted modal → create the submission record + advance the
 * violation, same as the web POST /api/submissions. Two quick queries —
 * safely inside the 3s ack window, no Inngest hop needed.
 */
async function handleMarkSubmittedSubmission(payload: {
  view: ModalViewState;
  user?: { id?: string };
}) {
  const confirmationNumber =
    payload.view.state?.values?.confirmation_number_block?.confirmation_number?.value?.trim() || null;

  let meta: { violationId?: string; pdfPath?: string; channelId?: string } = {};
  try {
    meta = JSON.parse(payload.view.private_metadata || '{}');
  } catch { /* handled below */ }
  if (!meta.violationId) return new NextResponse('', { status: 200 });

  const supabase = createAdminClient();
  const orgId = process.env.SLACK_ORG_ID;
  const { data: owner } = await supabase
    .from('profiles')
    .select('id')
    .eq('org_id', orgId)
    .eq('role', 'OWNER')
    .limit(1)
    .maybeSingle();

  const { error } = await supabase.from('submissions').insert({
    org_id: orgId,
    violation_id: meta.violationId,
    submitted_by: owner?.id ?? null,
    confirmation_number: confirmationNumber,
    generated_pdf_path: meta.pdfPath ?? null,
  });
  if (error) {
    return NextResponse.json({
      response_action: 'errors',
      errors: { confirmation_number_block: `Couldn't record the submission: ${error.message}` },
    });
  }

  await supabase
    .from('violations')
    .update({ status: 'SUBMITTED' })
    .eq('id', meta.violationId)
    .in('status', ['READY_FOR_SUBMISSION', 'PHOTOS_UPLOADED']);

  if (meta.channelId) {
    const label = await violationLabelFor(meta.violationId);
    await getSlackClient().chat.postMessage({
      channel: meta.channelId,
      text: `${label} marked as submitted`,
      blocks: [
        {
          type: 'section',
          text: {
            type: 'mrkdwn',
            text: `:classical_building: *${label}* is marked *submitted to the city*${confirmationNumber ? ` — confirmation \`${confirmationNumber}\`` : ''}. That closes the abatement loop. :tada:`,
          },
        },
      ],
    });
  }
  return new NextResponse('', { status: 200 });
}

async function violationLabelFor(violationId: string | undefined): Promise<string> {
  if (!violationId) return 'this violation';
  const { data: violation } = await createAdminClient()
    .from('violations')
    .select('notice_id, infraction_address')
    .eq('id', violationId)
    .single();
  return violation?.infraction_address ?? violation?.notice_id ?? 'this violation';
}

async function handleAssignContractorSubmission(payload: {
  view: {
    private_metadata?: string;
    state?: {
      values?: Record<string, Record<string, {
        selected_option?: { value?: string };
        selected_date?: string;
        value?: string;
      }>>;
    };
  };
  user?: { id?: string };
}) {
  const values = payload.view.state?.values ?? {};
  const get = (block: string, action: string) => values[block]?.[action];

  const selected = get('contractor_select_block', 'contractor_select')?.selected_option?.value;
  const newName = get('new_contractor_name_block', 'new_contractor_name')?.value?.trim();
  const newEmail = get('new_contractor_email_block', 'new_contractor_email')?.value?.trim();
  const newPhone = get('new_contractor_phone_block', 'new_contractor_phone')?.value?.trim();
  const dueDate = get('due_date_block', 'due_date')?.selected_date ?? null;
  const notes = get('notes_block', 'notes')?.value?.trim() ?? null;

  let metaSelected: ContractorOption | null = null;
  try {
    metaSelected = JSON.parse(payload.view.private_metadata || '{}').selected ?? null;
  } catch { /* no stashed selection */ }

  let contractor: { name: string; email: string; phone?: string | null } | null = null;
  if (newName && newEmail) {
    contractor = { name: newName, email: newEmail, phone: newPhone || null };
  } else if (metaSelected?.name && metaSelected?.email) {
    // Collapsed modal: the chooser blocks are gone; the pick lives in metadata
    contractor = metaSelected;
  } else if (selected) {
    try {
      contractor = JSON.parse(selected);
    } catch {
      contractor = null;
    }
  }

  if (!contractor?.name || !contractor?.email) {
    const errorBlock = newName || newEmail
      ? { [newName ? 'new_contractor_email_block' : 'new_contractor_name_block']: 'Both name and email are required for a new contractor.' }
      : { new_contractor_name_block: 'Pick an existing contractor above, or enter a new name and email.' };
    return NextResponse.json({ response_action: 'errors', errors: errorBlock });
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contractor.email)) {
    return NextResponse.json({
      response_action: 'errors',
      errors: { new_contractor_email_block: 'That email address doesn’t look valid.' },
    });
  }

  let meta: { violationId?: string; channelId?: string } = {};
  try {
    meta = JSON.parse(payload.view.private_metadata || '{}');
  } catch {
    // handled below
  }
  if (!meta.violationId) {
    return NextResponse.json({
      response_action: 'errors',
      errors: { new_contractor_name_block: 'Lost track of which violation this is for — reopen from the parse-results message.' },
    });
  }

  await inngest.send({
    name: 'slack/contractor.assign',
    data: {
      violationId: meta.violationId,
      channelId: meta.channelId ?? payload.user?.id,
      contractorName: contractor.name,
      contractorEmail: contractor.email,
      contractorPhone: contractor.phone ?? null,
      dueDate,
      notes,
    },
  });

  return new NextResponse('', { status: 200 });
}
