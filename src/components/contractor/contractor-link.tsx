'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';

type LinkState =
  | { state: 'active'; expiresAt: string; token: string }
  | { state: 'expired'; expiresAt: string }
  | { state: 'blocked' | 'error'; message: string };

const shortDate = new Intl.DateTimeFormat('en-US', {
  month: 'short', day: 'numeric', year: 'numeric',
  hour: 'numeric', minute: '2-digit', timeZone: 'America/New_York', timeZoneName: 'short',
});

export function ContractorLink({ workOrderId }: { workOrderId: string }) {
  const [link, setLink] = useState<LinkState | null>(null);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState('');
  const [manual, setManual] = useState('');
  const pending = useRef(false);

  const check = useCallback(async (renew = false) => {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setFeedback('');
    setManual('');
    try {
      const response = await fetch(`/api/work-orders/${workOrderId}/link`, {
        method: renew ? 'POST' : 'GET', cache: 'no-store',
      });
      const data = await response.json();
      if (!response.ok && data.state !== 'blocked') {
        const retry = response.status === 409 || response.status >= 500;
        setLink({ state: retry ? 'error' : 'blocked', message: data.error || 'Cannot access this link.' });
      } else {
        setLink(data);
        if (renew && data.state === 'active') setFeedback('New link ready. Copy it to share with the contractor.');
      }
    } catch {
      setLink({ state: 'error', message: 'Could not check the link. Please try again.' });
    } finally {
      setBusy(false);
      pending.current = false;
    }
  }, [workOrderId]);

  useEffect(() => {
    void check();
    const refresh = () => { void check(); };
    window.addEventListener('focus', refresh);
    return () => window.removeEventListener('focus', refresh);
  }, [check]);

  useEffect(() => {
    if (link?.state !== 'active') return;
    // A 30-day window exceeds a browser's maximum timeout.
    const delay = Date.parse(link.expiresAt) - Date.now();
    const timer = window.setTimeout(() => void check(), Math.min(2147483647, Math.max(1000, delay)));
    return () => window.clearTimeout(timer);
  }, [link, check]);

  const copy = async () => {
    if (link?.state !== 'active') return;
    if (Date.parse(link.expiresAt) <= Date.now()) return check();
    const url = new URL('/contractor/' + link.token, window.location.origin).href;
    try {
      await navigator.clipboard.writeText(url);
      setFeedback('Link copied.');
      setManual('');
    } catch {
      setFeedback('Select and copy the link below.');
      setManual(url);
    }
  };

  return (
    <div className="flex min-w-0 flex-col gap-2 text-sm text-slate-600">
      <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">Contractor photo link</p>
      <div className="flex flex-wrap items-center gap-3" aria-live="polite">
        {!link && <span>Checking access…</span>}
        {link?.state === 'expired' && <>
          <span className="text-amber-800">Expired {shortDate.format(new Date(link.expiresAt))}</span>
          <Button size="sm" disabled={busy} onClick={() => check(true)}>{busy ? 'Checking…' : 'Renew link'}</Button>
        </>}
        {link?.state === 'active' && <>
          <span>Expires {shortDate.format(new Date(link.expiresAt))}</span>
          <Button size="sm" disabled={busy} onClick={copy}>Copy link</Button>
        </>}
        {(link?.state === 'blocked' || link?.state === 'error') && <span>{link.message}</span>}
        {link?.state === 'error' && <Button size="sm" disabled={busy} onClick={() => check()}>Check again</Button>}
      </div>
      {link?.state === 'expired' && <p>Renew for 30 days on this work order. No email will be sent.</p>}
      {feedback && <p role="status">{feedback}</p>}
      {manual && <input aria-label="Contractor photo link" className="w-full rounded border p-2" readOnly value={manual} onFocus={e => e.target.select()} />}
    </div>
  );
}
