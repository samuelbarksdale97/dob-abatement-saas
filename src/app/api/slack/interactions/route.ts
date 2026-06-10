import { NextRequest, NextResponse } from 'next/server';
import { verifySlackSignature } from '@/lib/slack/verify';
import {
  extractNoiFiles,
  NOI_UPLOAD_MODAL_CALLBACK_ID,
} from '@/lib/slack/payload';
import { inngest } from '@/inngest/client';

/**
 * Interactivity endpoint — receives view_submission (and later block_actions)
 * payloads. Same 3-second ack window as commands: we validate, hand the file
 * metadata to Inngest, and return immediately. The actual download/parse runs
 * in the background, exactly like the web upload flow.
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

  if (
    payload.type === 'view_submission' &&
    payload.view?.callback_id === NOI_UPLOAD_MODAL_CALLBACK_ID
  ) {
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

  // Acknowledge anything we don't handle yet (block_actions etc.)
  return new NextResponse('', { status: 200 });
}
