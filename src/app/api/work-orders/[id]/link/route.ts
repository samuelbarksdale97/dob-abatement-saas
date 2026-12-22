import { randomUUID } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { createAdminClient, createClient } from '@/lib/supabase/server';
import { accessScope, contractorExpiry, permitsContractorAccess, type OrderScope } from '@/lib/contractor-access';

type Context = { params: Promise<{ id: string }> };
function json(body: object, status = 200) {
  return NextResponse.json(body, { status, headers: { 'Cache-Control': 'private, no-store' } });
}

async function manageLink({ params }: Context, renew: boolean) {
  try {
    const session = await createClient();
    const { data: { user }, error } = await session.auth.getUser();
    if (error || !user) return json({ error: 'Sign in again to manage this link.' }, 401);

    const { data: profile } = await session.from('profiles').select('org_id, role').eq('id', user.id).single();
    if (!profile?.org_id || !['PROJECT_MANAGER', 'ADMIN', 'OWNER'].includes(profile.role)) {
      return json({ error: 'Only a manager or administrator can manage contractor links.' }, 403);
    }

    const { id } = await params;
    const db = createAdminClient();
    const { data: link, error: lookupError } = await db.from('contractor_tokens')
      .select(`id,org_id,work_order_id,token,expires_at,revoked_at,${accessScope}`)
      .eq('org_id', profile.org_id).eq('work_order_id', id)
      .order('created_at', { ascending: false }).limit(1).maybeSingle()
      .overrideTypes<{
        id: string; org_id: string; work_order_id: string; token: string;
        expires_at: string; revoked_at: string | null; work_orders: OrderScope;
      } | null, { merge: false }>();

    if (lookupError) return json({ error: 'Could not check contractor access.' }, 500);
    if (!link) return json({ error: 'No contractor link found for this work order.' }, 404);
    if (link.revoked_at || !permitsContractorAccess(link)) {
      return json({ state: 'blocked', message: link.revoked_at ? 'This link was revoked.'
        : 'Contractor access is closed for this work order or notice.' }, renew ? 409 : 200);
    }

    const now = Date.now();
    if (Date.parse(link.expires_at) > now) {
      // Retrying a completed renewal must not invalidate the newly shared URL.
      return json({ state: 'active', expiresAt: link.expires_at, token: link.token });
    }
    if (!renew) return json({ state: 'expired', expiresAt: link.expires_at });

    const token = randomUUID();
    const expiresAt = contractorExpiry(now);
    // Compare and swap the original row. Never create another order or un-revoke a link.
    const { data: changed, error: updateError } = await db.from('contractor_tokens')
      .update({ token, expires_at: expiresAt, last_accessed_at: null })
      .eq('id', link.id).eq('org_id', profile.org_id).eq('work_order_id', id)
      .eq('expires_at', link.expires_at).is('revoked_at', null)
      .select('id').maybeSingle();
    if (updateError) return json({ error: 'Could not renew this link. Please try again.' }, 500);
    if (changed?.id !== link.id) return json({ error: 'Access changed. Please check the link again.' }, 409);
    // Record the renewal on the notice without storing either bearer credential.
    // An audit outage must not misreport a committed rotation as failed.
    const { error: auditError } = await db.from('audit_log').insert({
      org_id: profile.org_id, table_name: 'violations', record_id: link.work_orders.violations.id,
      action: 'CONTRACTOR_LINK_RENEWED', changed_by: user.id,
      old_values: { work_order_id: id, expires_at: link.expires_at },
      new_values: { work_order_id: id, expires_at: expiresAt },
    });
    if (auditError) console.warn('Could not record contractor link renewal', auditError.code);
    return json({ state: 'active', expiresAt, token });
  } catch {
    return json({ error: 'Could not manage the contractor link.' }, 500);
  }
}

export function GET(_request: NextRequest, context: Context) {
  return manageLink(context, false);
}

export function POST(_request: NextRequest, context: Context) {
  return manageLink(context, true);
}
