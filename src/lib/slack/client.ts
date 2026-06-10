import { WebClient } from '@slack/web-api';

let client: WebClient | null = null;

export function getSlackClient(): WebClient {
  if (!client) {
    const token = process.env.SLACK_BOT_TOKEN;
    if (!token) throw new Error('SLACK_BOT_TOKEN is not set');
    client = new WebClient(token);
  }
  return client;
}

/**
 * Download a file a user uploaded to Slack. url_private_download requires the
 * bot token as a Bearer header; without it (or without files:read) Slack
 * returns an HTML login page with HTTP 200 — so we reject HTML responses
 * explicitly rather than silently storing a login page as a "PDF".
 */
export async function downloadSlackFile(urlPrivateDownload: string): Promise<Buffer> {
  const token = process.env.SLACK_BOT_TOKEN;
  if (!token) throw new Error('SLACK_BOT_TOKEN is not set');

  const res = await fetch(urlPrivateDownload, {
    headers: { Authorization: `Bearer ${token}` },
  });

  if (!res.ok) {
    throw new Error(`Slack file download failed: HTTP ${res.status}`);
  }
  const contentType = res.headers.get('content-type') ?? '';
  if (contentType.includes('text/html')) {
    throw new Error(
      'Slack returned an HTML page instead of file bytes — bot token missing files:read or file not accessible to the app',
    );
  }
  return Buffer.from(await res.arrayBuffer());
}
