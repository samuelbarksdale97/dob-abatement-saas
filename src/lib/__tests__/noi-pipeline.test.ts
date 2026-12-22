import { beforeEach, describe, expect, it, vi } from 'vitest';
import { runWebParse } from '../noi-pipeline';

const { from, download, extract } = vi.hoisted(() => ({
  from: vi.fn(), download: vi.fn(), extract: vi.fn(),
}));

vi.mock('@/lib/supabase/server', () => ({
  createAdminClient: () => ({ from, storage: { from: () => ({ download }) } }),
}));
vi.mock('@/lib/ai/gemini', () => ({ parseNOIPdf: extract, analyzePdfPages: vi.fn() }));

const job = { violationId: 'saved', pdfStoragePath: 'uploads/sample.pdf', orgId: 'org' };
const fresh = () => ({
  id: job.violationId, org_id: job.orgId, pdf_storage_path: job.pdfStoragePath,
  parse_status: 'pending', parse_metadata: { steps: [{ step: 'ai_parse', status: 'pending' }] },
});
let row = fresh();

beforeEach(() => {
  vi.clearAllMocks();
  row = fresh();
  download.mockResolvedValue({ data: { arrayBuffer: async () => Buffer.from('%PDF-test') } });
  extract.mockRejectedValue(new Error('sensitive provider details'));
  // Model the conditional UPDATE atomically, including all ownership filters.
  from.mockImplementation(() => {
    const filters: ((r: Record<string, unknown>) => boolean)[] = [];
    let update = {};
    const execute = () => {
      const match = filters.every(matches => matches(row));
      if (match) Object.assign(row, update);
      return { data: match ? structuredClone(row) : null, error: null };
    };
    return {
      select() { return this; },
      update(values: object) { update = values; return this; },
      eq(key: string, value: string) { filters.push(r => r[key] === value); return this; },
      in(key: string, values: string[]) { filters.push(r => values.includes(String(r[key]))); return this; },
      single: execute,
      maybeSingle: execute,
      then(resolve: (v: unknown) => void) { resolve(execute()); },
    };
  });
});

describe('web NOI processing', () => {
  it('claims a pending row once, reports provider failure and does not expose the raw error', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const outcomes = await Promise.all([runWebParse(job), runWebParse(job)]);
      expect(outcomes.filter(result => 'skipped' in result)).toHaveLength(1);
      expect(download).toHaveBeenCalledTimes(1);
      expect(extract).toHaveBeenCalledTimes(1);
      expect(row.parse_status).toBe('failed');
      expect(row.parse_metadata.steps[0].status).toBe('failed');
      expect(JSON.stringify(row)).not.toContain('sensitive provider details');
    } finally {
      log.mockRestore();
    }
  });

  it('skips an unrelated organization, stale path or already finished upload', async () => {
    await runWebParse({ ...job, orgId: 'other' });
    await runWebParse({ ...job, pdfStoragePath: 'uploads/other.pdf' });
    expect(row).toEqual(fresh());
    row.parse_status = 'completed';
    await runWebParse(job);
    expect(row.parse_status).toBe('completed');
    expect(download).not.toHaveBeenCalled();
  });
});
