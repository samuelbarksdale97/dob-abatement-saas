// Read-only replay: no model calls, database mutations, or writes to disk.
// Run with Node 24+; see docs/noi-integrity.md. Output contains private case IDs.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createClient } from '@supabase/supabase-js';
import { matchEvidence, evidenceIssues, citationKey, deadlineDate, periodDays } from '../src/lib/noi-evidence.ts';
import { inspectNOI } from '../src/lib/pdf/noi-inventory.ts';

const [, , mode, input] = process.argv;
async function live(org) {
  if (!/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(org)) throw new Error('Specify one organization ID');
  const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  async function all(table, fields, narrow = q => q) {
    const records = [];
    for (;;) {
      const query = db.from(table).select(fields).eq('org_id', org).order('id');
      const { data, error } = await narrow(query).range(records.length, records.length + 499);
      if (error) throw new Error('Cannot read ' + table);
      if (!data.length) return records;
      records.push(...data);
    }
  }
  const [notices,items,photos,orders,submissions,history]=await Promise.all([
   all("violations","id,notice_id,status,parse_status,created_at,updated_at,date_of_service,abatement_deadline,pdf_storage_path,parse_metadata,raw_ai_output"),
   all("violation_items","id,violation_id,item_number,task_description,specific_location,violation_code,abatement_deadline,updated_at"),
   all("photos","id,violation_id,violation_item_id,photo_type,status,page_number,matched_violation_code,metadata,storage_path,updated_at"),
   all("work_orders","id,violation_id,status"),
   all("submissions","id,violation_id,response_status"),
   all("audit_log","record_id,action,table_name,created_at",q=>q.eq("table_name","violations"))
  ]);
  const rows=notices.map(({pdf_storage_path,raw_ai_output,parse_metadata:m,...n})=>{
   const logs=m?.logs??[];
   return {...n,pdf_storage_path,stored:!!pdf_storage_path,expected:m?.items_found??raw_ai_output?.work_orders?.length,detected:m?.gemini_page_meta?.evidence_photo_count,total:m?.total_pages,
   duplicate:!!m?.duplicate_detected,orig:m?.duplicate_violation_id,
   pages:logs.find(l=>l.data?.page_summary)?.data.page_summary?.filter(p=>p.is_photo).map(p=>p.page),
   items:items.filter(i=>i.violation_id===n.id),
   photos:photos.filter(p=>p.violation_id===n.id).map(({metadata,storage_path,...p})=>({...p,sameDoc:storage_path===pdf_storage_path,metadata,description:metadata?.description||"",inspectorId:metadata?.inspector_photo_id})),orders:orders.filter(o=>o.violation_id===n.id).length,submissions:submissions.filter(s=>s.violation_id===n.id).length}
  });
  return { rows, history, pdf: async row => {
    if (!row.pdf_storage_path) throw new Error('Source unavailable');
    const { data, error } = await db.storage.from('noi-pdfs').download(row.pdf_storage_path);
    if (error || !data) throw new Error('Source unavailable');
    return Buffer.from(await data.arrayBuffer());
  }};
}

async function offline(folder) {
  const snapshot = JSON.parse(await readFile(join(folder, 'replay.json'), 'utf8'));
  return { ...snapshot, pdf: row => {
    if (!/^[a-z0-9-]+$/i.test(row.notice_id)) throw new Error('Invalid notice number');
    return readFile(join(folder, row.notice_id + '.pdf'));
  }};
}

if (!input || !['--org', '--offline'].includes(mode)) {
  throw new Error('Usage: node tools/backtest-noi.mjs --org UUID | --offline directory');
}
const { rows, history, pdf } = await (mode === '--org' ? live(input) : offline(input));
const done = rows.filter(n => n.parse_status === 'completed');
const cases = [];
const keys = rows.filter(n => n.notice_id && !['duplicate', 'failed'].includes(n.parse_status))
  .map(n => n.notice_id.trim().toUpperCase());
const duplicateKeys = [...new Set(keys.filter((key, i) => keys.indexOf(key) !== i))];
for (const n of done.sort((a,b) => (a.notice_id ?? '').localeCompare(b.notice_id ?? ''))) {
  const { items, photos } = n;
  const inspectors = photos.filter(p => p.photo_type === 'INSPECTOR');
  const after = photos.filter(p => p.photo_type === 'AFTER');
  const byId = id => items.find(i => i.id === id)?.item_number ?? null;
  const pages = inspectors.map(p => p.page_number);
  const issues = evidenceIssues(items, photos.map(p => ({ ...p, metadata: { ...p.metadata, description:p.description, inspector_photo_id: p.inspectorId } })), {
    items_found: n.expected, gemini_page_meta: { evidence_photo_count: n.detected },
  });
  const changes = [];
  let unlinked = 0, legacy = 0;
  for (const p of inspectors) {
    if (!p.sameDoc) issues.push('Source mismatch p.' + p.page_number);
    if (!p.violation_item_id) unlinked++;
    if (p.metadata?.match_reason === 'manual') continue;
    const match = matchEvidence({ violation_code: p.matched_violation_code, description: p.description,
      location: p.metadata?.location, caption: p.metadata?.caption }, items);
    if (match.itemId !== p.violation_item_id) {
      changes.push({ page: p.page_number, from: byId(p.violation_item_id), to: byId(match.itemId), reason: match.reason });
    }
  }
  for (const photo of after) if (!photo.inspectorId) legacy++;
  let source = null;
  try { source = await inspectNOI(await pdf(n)); }
  catch { issues.push('PDF could not be read'); }
  const printed = source?.rows ?? [];
  const missing = (source?.exhibits ?? []).filter(p => !pages.includes(p));
  const missingItems = printed.filter(r => !items.some(i => i.item_number === r.item)).map(r => r.item);
  const terms = [];
  for (const row of printed) {
    const item = items.find(i => i.item_number === row.item);
    if (!item) continue;
    if (citationKey(row.code) !== citationKey(item.violation_code)) issues.push('Citation mismatch #' + row.item);
    if (!row.days || row.days !== periodDays(item.abatement_deadline)) terms.push(row.item);
  }
  const calculated = deadlineDate(n.date_of_service, items.map(i => i.abatement_deadline));
  if (!calculated || calculated !== n.abatement_deadline) issues.push('Verify period and service date');
  if (n.pages?.some(p => !pages.includes(p))) issues.push('Previously detected photo page not saved');
  if (source && n.total !== source.pageCount &&
      n.total !== source.pageCount - source.emptyPages.length) issues.push('Check page count');
  cases.push({ id:n.id, notice:n.notice_id, status:n.status, items:items.length, inspectors:inspectors.length,
    after:after.length, orders:n.orders, submissions:n.submissions, previous:n.duplicate && !!n.orig,
    printed:printed.length, pages:source?.pageCount, exhibits:source?.exhibits.length, missing,
    missingItems, changes, unlinked, legacy, terms, issues });
}
const totals = Object.fromEntries(['items','inspectors','after','orders','submissions','unlinked','legacy','printed','exhibits']
  .map(key => [key, cases.reduce((count,c) => count + (c[key] ?? 0),0)]));
const missingHistory = history.filter(h => !rows.some(r => r.id === h.record_id));
console.log(JSON.stringify({ totals, completed:done.length, duplicateKeys,
  states:Object.fromEntries([...new Set(rows.map(r=>r.parse_status))].map(s=>[s,rows.filter(n=>n.parse_status===s).length])),
  history:history.length, absentIds:new Set(missingHistory.map(h=>h.record_id)).size,
  actions:[...new Set(history.map(h=>h.action))],
  unavailableOriginals:done.filter(n=>n.orig&&!rows.some(r=>r.id===n.orig)).length,
  cases },null,2));
if (cases.some(c => !c.pages)) process.exitCode = 1;
