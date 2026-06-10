import { NextRequest, NextResponse } from 'next/server';
import { verifySlackSignature } from '@/lib/slack/verify';
import { getSlackClient } from '@/lib/slack/client';
import { buildNoiUploadModal } from '@/lib/slack/blocks';

/**
 * Slash command endpoint (/noi). Slack gives us 3 seconds to respond and the
 * trigger_id is single-use with the same 3s lifetime, so the only work here
 * is opening the upload modal.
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

  const params = new URLSearchParams(rawBody);
  const command = params.get('command');
  const triggerId = params.get('trigger_id');
  const channelId = params.get('channel_id');
  const userId = params.get('user_id');

  if (command !== '/noi' || !triggerId) {
    return new NextResponse('Unknown command', { status: 200 });
  }

  try {
    await getSlackClient().views.open({
      trigger_id: triggerId,
      view: buildNoiUploadModal(JSON.stringify({ channelId, userId })),
    });
  } catch (error) {
    console.error('Slack views.open failed:', error);
    return new NextResponse(
      'Could not open the upload dialog — try again in a moment.',
      { status: 200 },
    );
  }

  // Empty 200 = command handled, nothing extra posted to the channel.
  return new NextResponse('', { status: 200 });
}
