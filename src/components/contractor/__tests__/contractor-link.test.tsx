import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ContractorLink } from '../contractor-link';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('work order dashboard', () => {
  it('replaces stale copy with renewal and only copies the fresh link on request', async () => {
    const user = userEvent.setup();
    const fetch = vi.fn()
      .mockResolvedValueOnce(Response.json({ state: 'expired', expiresAt: '2025-01-10T12:00:00Z' }))
      .mockResolvedValueOnce(Response.json({ state: 'active', token: 'new-link', expiresAt: new Date(Date.now() + 86400000).toISOString() }));
    vi.stubGlobal('fetch', fetch);
    render(<ContractorLink workOrderId="order" />);
    const renew = await screen.findByRole('button', { name: 'Renew link' });
    expect(screen.queryByRole('button', { name: 'Copy link' })).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(1);
    await user.click(renew);
    const copy = await screen.findByRole('button', { name: 'Copy link' });
    expect(fetch).toHaveBeenLastCalledWith('/api/work-orders/order/link', expect.objectContaining({ method: 'POST' }));
    expect(await navigator.clipboard.readText()).toBe('');
    await user.click(copy);
    expect(await navigator.clipboard.readText()).toBe(window.location.origin + '/contractor/new-link');
    expect(await screen.findByText(/Link copied/)).toBeInTheDocument();
  });

  it('does not offer link actions after filing', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ state: 'blocked', message: 'Access closed' })));
    render(<ContractorLink workOrderId="order" />);
    expect(await screen.findByText('Access closed')).toBeInTheDocument();
    expect(screen.queryByRole('button')).toBeNull();
  });
});
