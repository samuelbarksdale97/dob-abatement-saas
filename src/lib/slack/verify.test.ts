import { describe, it, expect } from 'vitest';
import { createHmac } from 'crypto';
import { verifySlackSignature } from './verify';

const SECRET = 'test-signing-secret-8f742';

function sign(body: string, timestamp: string, secret = SECRET): string {
  const base = `v0:${timestamp}:${body}`;
  return `v0=${createHmac('sha256', secret).update(base).digest('hex')}`;
}

describe('verifySlackSignature', () => {
  const body = 'payload=%7B%22type%22%3A%22view_submission%22%7D';

  it('accepts a valid signature with a fresh timestamp', () => {
    const ts = String(Math.floor(Date.now() / 1000));
    expect(verifySlackSignature(SECRET, body, ts, sign(body, ts))).toBe(true);
  });

  it('rejects a tampered body', () => {
    const ts = String(Math.floor(Date.now() / 1000));
    const sig = sign(body, ts);
    expect(verifySlackSignature(SECRET, body + 'x', ts, sig)).toBe(false);
  });

  it('rejects a signature made with the wrong secret', () => {
    const ts = String(Math.floor(Date.now() / 1000));
    expect(
      verifySlackSignature(SECRET, body, ts, sign(body, ts, 'wrong-secret')),
    ).toBe(false);
  });

  it('rejects a stale timestamp (replay protection, >5 min)', () => {
    const stale = String(Math.floor(Date.now() / 1000) - 60 * 6);
    expect(verifySlackSignature(SECRET, body, stale, sign(body, stale))).toBe(false);
  });

  it('rejects missing signature or timestamp', () => {
    const ts = String(Math.floor(Date.now() / 1000));
    expect(verifySlackSignature(SECRET, body, null, sign(body, ts))).toBe(false);
    expect(verifySlackSignature(SECRET, body, ts, null)).toBe(false);
  });

  it('rejects a malformed signature without throwing', () => {
    const ts = String(Math.floor(Date.now() / 1000));
    expect(verifySlackSignature(SECRET, body, ts, 'v0=nothex')).toBe(false);
    expect(verifySlackSignature(SECRET, body, ts, 'garbage')).toBe(false);
  });
});
