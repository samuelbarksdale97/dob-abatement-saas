import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createHmac } from 'crypto';
import type { NextRequest } from 'next/server';

const sendMock = vi.fn().mockResolvedValue({ ids: ['evt_1'] });
vi.mock('@/inngest/client', () => ({
  inngest: { send: (...args: unknown[]) => sendMock(...args) },
}));

import { POST } from './route';

const SECRET = 'test-secret';
process.env.SLACK_SIGNING_SECRET = SECRET;

function slackRequest(payload: object): NextRequest {
  const rawBody = `payload=${encodeURIComponent(JSON.stringify(payload))}`;
  const ts = String(Math.floor(Date.now() / 1000));
  const sig = `v0=${createHmac('sha256', SECRET).update(`v0:${ts}:${rawBody}`).digest('hex')}`;
  return new Request('http://localhost/api/slack/interactions', {
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      'x-slack-request-timestamp': ts,
      'x-slack-signature': sig,
    },
    body: rawBody,
  }) as unknown as NextRequest;
}

const viewSubmission = {
  type: 'view_submission',
  team: { id: 'T123' },
  user: { id: 'U123' },
  view: {
    callback_id: 'noi_upload_modal',
    private_metadata: JSON.stringify({ channelId: 'C456', userId: 'U123' }),
    state: {
      values: {
        noi_file_block: {
          noi_files: {
            type: 'file_input',
            files: [
              {
                id: 'F789',
                name: 'noi.pdf',
                mimetype: 'application/pdf',
                url_private_download: 'https://files.slack.com/files-pri/T123-F789/download/noi.pdf',
              },
            ],
          },
        },
      },
    },
  },
};

describe('POST /api/slack/interactions', () => {
  beforeEach(() => sendMock.mockClear());

  it('rejects requests with an invalid signature', async () => {
    const req = slackRequest(viewSubmission);
    const badReq = new Request(req.url, {
      method: 'POST',
      headers: {
        'x-slack-request-timestamp': req.headers.get('x-slack-request-timestamp')!,
        'x-slack-signature': 'v0=' + '0'.repeat(64),
      },
      body: `payload=${encodeURIComponent(JSON.stringify(viewSubmission))}`,
    }) as unknown as NextRequest;

    const res = await POST(badReq);
    expect(res.status).toBe(401);
    expect(sendMock).not.toHaveBeenCalled();
  });

  it('enqueues slack/noi.uploaded with file + channel context on modal submit', async () => {
    const res = await POST(slackRequest(viewSubmission));
    expect(res.status).toBe(200);
    expect(await res.text()).toBe(''); // empty body closes the modal

    expect(sendMock).toHaveBeenCalledOnce();
    expect(sendMock.mock.calls[0][0]).toMatchObject({
      name: 'slack/noi.uploaded',
      data: {
        file: {
          id: 'F789',
          name: 'noi.pdf',
          url_private_download: expect.stringContaining('files.slack.com'),
        },
        channelId: 'C456',
        slackUserId: 'U123',
        teamId: 'T123',
      },
    });
  });

  it('returns a validation error when no file was attached', async () => {
    const empty = structuredClone(viewSubmission);
    empty.view.state.values.noi_file_block.noi_files.files = [];
    const res = await POST(slackRequest(empty));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.response_action).toBe('errors');
    expect(sendMock).not.toHaveBeenCalled();
  });

  it('acks unhandled interaction types without enqueueing', async () => {
    const res = await POST(slackRequest({ type: 'block_actions', actions: [] }));
    expect(res.status).toBe(200);
    expect(sendMock).not.toHaveBeenCalled();
  });
});
