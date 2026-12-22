import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { POST } from '../route';

const { after, runWebParse, send, getUser, single, insert } = vi.hoisted(() => ({
  after: vi.fn(), runWebParse: vi.fn(), send: vi.fn(), getUser: vi.fn(),
  single: vi.fn(), insert: vi.fn().mockReturnThis(),
}));

vi.mock('next/server', async importOriginal => ({
  ...await importOriginal<typeof import('next/server')>(), after,
}));
vi.mock('@/lib/supabase/server', () => ({
  createClient: async () => ({
    auth: { getUser },
    from: () => ({ select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(), insert, single }),
  }),
}));
vi.mock('@/lib/noi-pipeline', () => ({ runWebParse }));
vi.mock('@/inngest/client', () => ({ inngest: { send } }));

const request = () => new NextRequest('http://localhost/api/parse', {
  method: 'POST', body: JSON.stringify({ pdfStoragePath: 'uploads/notice.pdf', orgId: 'other' }),
});

describe('manual NOI uploads', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    single.mockReset();
    getUser.mockResolvedValue({ data: { user: { id: 'owner' } } });
    send.mockResolvedValue({ ids: ['accepted-but-not-dispatched'] });
  });

  it('starts processing without depending on a queue callback', async () => {
    single.mockResolvedValueOnce({ data: { org_id: 'org', role: 'PROJECT_MANAGER' } })
      .mockResolvedValueOnce({ data: { id: 'upload' } });
    const response = await POST(request());
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ violationId: 'upload' });
    expect(after).toHaveBeenCalledTimes(1);
    await after.mock.calls[0][0]();
    expect(runWebParse).toHaveBeenCalledWith({
      orgId: 'org', violationId: 'upload', pdfStoragePath: 'uploads/notice.pdf',
    });
    expect(send).not.toHaveBeenCalled();
  });

  it('does not schedule work on a rejected request or a failed insert', async () => {
    getUser.mockResolvedValueOnce({ data: { user: null } });
    expect((await POST(request())).status).toBe(401);
    single.mockResolvedValueOnce({ data: { org_id: 'org', role: 'CONTRACTOR' } });
    expect((await POST(request())).status).toBe(403);
    expect(insert).not.toHaveBeenCalled();
    single.mockResolvedValueOnce({ data: { org_id: 'org', role: 'ADMIN' } })
      .mockResolvedValueOnce({ data: null, error: { message: 'insert failed' } });
    expect((await POST(request())).status).toBe(500);
    expect(after).not.toHaveBeenCalled();
  });
});
