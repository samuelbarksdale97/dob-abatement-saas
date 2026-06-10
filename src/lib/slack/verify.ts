import { createHmac, timingSafeEqual } from 'crypto';

const MAX_AGE_SECONDS = 60 * 5; // Slack-recommended replay window

/**
 * Verify Slack's v0 request signature.
 * https://docs.slack.dev/authentication/verifying-requests-from-slack
 *
 * Must be computed over the RAW request body — read request.text() before
 * any parsing, since re-serialized form data won't byte-match.
 */
export function verifySlackSignature(
  signingSecret: string,
  rawBody: string,
  timestamp: string | null,
  signature: string | null,
): boolean {
  if (!timestamp || !signature) return false;

  const ts = Number(timestamp);
  if (!Number.isFinite(ts)) return false;
  if (Math.abs(Date.now() / 1000 - ts) > MAX_AGE_SECONDS) return false;

  const expected = `v0=${createHmac('sha256', signingSecret)
    .update(`v0:${timestamp}:${rawBody}`)
    .digest('hex')}`;

  const a = Buffer.from(expected);
  const b = Buffer.from(signature);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}
