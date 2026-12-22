// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createClient } from '@supabase/supabase-js';
import { NextRequest } from 'next/server';
import { mockContractorToken } from '@/test/helpers/mock-data';
import { GET, POST } from '../route';

const { staff, admin } = vi.hoisted(() => ({ staff: vi.fn(), admin: vi.fn() }));
vi.mock('@/lib/supabase/server', () => ({ createClient: staff, createAdminClient: admin }));

const makeLink = () => ({
  ...mockContractorToken({ expires_at: '2025-01-01T00:00:00Z' }),
  work_orders: {
    id: 'wo-123', org_id: 'org-123', status: 'COMPLETED',
    violations: { id: 'notice', org_id: 'org-123', status: 'READY_FOR_SUBMISSION', submissions: [] as { id: string }[] },
  },
});
let link: ReturnType<typeof makeLink>;
let role: string;
let lostRace: boolean;
const writes = vi.fn();
const audit = vi.fn();
const request = (method: 'GET' | 'POST') =>
  (method === 'GET' ? GET : POST)(new NextRequest('http://localhost/api/work-orders/wo-123/link', { method }), {
    params: Promise.resolve({ id: 'wo-123' }),
  });

beforeEach(() => {
  vi.clearAllMocks();
  link = makeLink();
  role = 'PROJECT_MANAGER';
  lostRace = false;
  const db = createClient('http://localhost', 'test', {
    global: {
      fetch: async (input, init) => {
        const url = new URL(String(input));
        if (url.pathname.endsWith('/profiles')) return Response.json({ org_id: 'org-123', role });
        if (url.pathname.endsWith('/audit_log') && init?.method === 'POST') {
          audit(JSON.parse(String(init.body)));
          return new Response(null, { status: 201 });
        }
        if (!url.pathname.endsWith('/contractor_tokens')) throw Error('unexpected table');
        if (url.searchParams.get('org_id') !== 'eq.' + link.org_id ||
            url.searchParams.get('work_order_id') !== 'eq.' + link.work_order_id) return Response.json([]);
        if (init?.method === 'PATCH') {
          const patch = JSON.parse(String(init.body));
          writes(patch, url.searchParams);
          if (lostRace) return Response.json({ code: 'PGRST116', details: 'The result contains 0 rows' }, { status: 406 });
          Object.assign(link, patch);
          return Response.json({ id: link.id });
        }
        return Response.json([link]);
      },
    },
  });
  staff.mockReturnValue({ from: db.from.bind(db), auth: { getUser: async () => ({ data: { user: { id: 'staff' } } }) } });
  admin.mockReturnValue(db);
});

describe('contractor link renewal', () => {
  it('reports expiry without sharing the stale link, then rotates it on the same completed unfiled order', async () => {
    const old = link.token;
    const status = await request('GET');
    expect(await status.json()).toEqual({ state: 'expired', expiresAt: link.expires_at });
    expect(status.headers.get('cache-control')).toContain('no-store');
    expect(writes).not.toHaveBeenCalled();
    const response = await request('POST');
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.state).toBe('active');
    expect(body.token).not.toBe(old);
    expect(Date.parse(body.expiresAt) - Date.now()).toBeCloseTo(30 * 86400000, -3);
    expect(writes).toHaveBeenCalledWith({ token: body.token, expires_at: body.expiresAt, last_accessed_at: null }, expect.anything());
    expect(writes.mock.calls[0][1].get('revoked_at')).toBe('is.null');
    expect(writes.mock.calls[0][1].get('expires_at')).toContain('eq.2025-01-01');
  });
  it('reuses the active link on retries without extending it again', async () => {
    const first = await (await request('POST')).json();
    expect(await (await request('POST')).json()).toEqual(first);
    expect(await (await request('GET')).json()).toEqual(first);
    expect(writes).toHaveBeenCalledTimes(1);
    expect(audit).toHaveBeenCalledTimes(1);
    expect(audit).toHaveBeenCalledWith(expect.objectContaining({
      record_id: 'notice', changed_by: 'staff', org_id: 'org-123', action: 'CONTRACTOR_LINK_RENEWED',
    }));
    expect(JSON.stringify(audit.mock.calls)).not.toContain(first.token);
  });

  it('does not return a second link when another renewal or revocation wins the race', async () => {
    lostRace = true;
    const response = await request('POST');
    expect(response.status).toBe(409);
    expect(await response.json()).not.toHaveProperty('token');
  });

  it.each(['SUBMITTED', 'CLOSED', 'APPROVED', 'REJECTED', 'ADDITIONAL_INFO_REQUESTED'])(
    'does not share or renew a link for a %s notice', async (status) => {
      link.work_orders.violations.status = status;
      expect((await (await request('GET')).json()).state).toBe('blocked');
      expect((await request('POST')).status).toBe(409);
      expect(writes).not.toHaveBeenCalled();
    },
  );

  it.each(['filed', 'cancelled', 'revoked', 'foreign parent'])('denies access: %s', async (condition) => {
    if (condition === 'filed') link.work_orders.violations.submissions.push({ id: 'filing' });
    if (condition === 'cancelled') link.work_orders.status = 'CANCELLED';
    if (condition === 'revoked') Object.assign(link, { revoked_at: new Date().toISOString() });
    if (condition === 'foreign parent') link.work_orders.violations.org_id = 'other';
    expect((await request('POST')).status).toBe(409);
    expect(writes).not.toHaveBeenCalled();
  });

  it('requires sign-in, a management role and a matching organization', async () => {
    staff.mockResolvedValueOnce({ auth: { getUser: async () => ({ data: { user: null } }) } });
    expect((await request('POST')).status).toBe(401);
    role = 'CONTRACTOR';
    expect((await request('POST')).status).toBe(403);
    expect(admin).not.toHaveBeenCalled();
    role = 'OWNER';
    link.org_id = 'other';
    expect((await request('POST')).status).toBe(404);
    expect(writes).not.toHaveBeenCalled();
  });
});
