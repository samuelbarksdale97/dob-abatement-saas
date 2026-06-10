import { NextRequest, NextResponse } from 'next/server';
import { verifySlackSignature } from '@/lib/slack/verify';
import {
  extractNoiFiles,
  NOI_UPLOAD_MODAL_CALLBACK_ID,
} from '@/lib/slack/payload';
import {
  ASSIGN_CONTRACTOR_ACTION_ID,
  ASSIGN_CONTRACTOR_MODAL_CALLBACK_ID,
  buildAssignContractorModal,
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
  }

  if (payload.type === 'block_actions') {
    const action = payload.actions?.[0];
    if (action?.action_id === ASSIGN_CONTRACTOR_ACTION_ID) {
      return handleAssignContractorButton(payload, action);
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

  let contractor: { name: string; email: string; phone?: string | null } | null = null;
  if (newName && newEmail) {
    contractor = { name: newName, email: newEmail, phone: newPhone || null };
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
