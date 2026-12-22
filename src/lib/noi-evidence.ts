export type EvidenceItem = { id: string; violation_code: string | null; specific_location: string | null; task_description: string | null };
export type EvidencePage = { violation_code: string | null; description: string; caption?: string | null; location?: string | null };

export type EvidenceMatch = {
  itemId: string | null;
  reason: 'citation' | 'location' | 'details' | 'missing_code' | 'unknown_code' | 'location_conflict' | 'ambiguous';
};

// Normalize typography, but never collapse different code families to a section number.
export const citationKey = (value?: string | null) =>
  (value ?? '').toLowerCase().replace(/[\s§‐‑–—-]/g, '');
const normalize = (text?: string | null) =>
  (text ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

const generic = new Set(
  ('the with and for from this that are not all any per into type room interior ' +
   'repair replace proper properly corrective action install paint prime strip ' +
   'defective surface surfaces damage damaged showing photo evidence exhibit').split(' '),
);
function tokens(text: string) {
  return new Set(normalize(text).split(' ').filter(w => w.length > 2 && !generic.has(w))
    .map(w => w.length > 4 && !w.endsWith('ss') ? w.replace(/s$/, '') : w));
}

export function matchEvidence(page: EvidencePage, items: EvidenceItem[]): EvidenceMatch {
  const code = citationKey(page.violation_code);
  if (!code) return { itemId: null, reason: 'missing_code' };
  let candidates = items.filter(i => citationKey(i.violation_code) === code);
  if (!candidates.length) return { itemId: null, reason: 'unknown_code' };

  const location = normalize(page.location);
  const text = page.caption?.trim() || page.description;
  const phrase = ' ' + normalize(text) + ' ';
  const rooms = candidates.filter(i => {
    const room = normalize(i.specific_location);
    return room && (location ? room === location : phrase.includes(' ' + room + ' '));
  });
  if (location && !rooms.length) return { itemId: null, reason: 'location_conflict' };
  if (candidates.length === 1) return { itemId: candidates[0].id, reason: 'citation' };
  if (rooms.length === 1) return { itemId: rooms[0].id, reason: 'location' };
  if (rooms.length) candidates = rooms;

  // Compare distinguishing words only. A shorter note must not beat a longer,
  // more specific one merely because it shares boilerplate with the caption.
  const words = tokens(text);
  const notes = candidates.map(item => tokens(item.task_description ?? ''));
  const ranked = candidates.map((item, i) => {
    const clues = [...words].filter(w => notes[i].has(w) && !notes.every(note => note.has(w)));
    return { item, clues };
  }).sort((a,b) => b.clues.length - a.clues.length);
  const [best, second] = ranked;
  if (!best.clues.length || best.clues.length === second.clues.length) {
    return { itemId: null, reason: 'ambiguous' };
  }
  return { itemId: best.item.id, reason: 'details' };
}

type AnalyzedPage = EvidencePage & { page_number: number; is_evidence_photo: boolean };
export function planEvidence(pages: AnalyzedPage[], items: EvidenceItem[], pageCount: number) {
  const seen = new Set<number>();
  for (const { page_number: page } of pages) {
    if (!Number.isInteger(page) || page < 1 || page > pageCount || seen.has(page)) {
      throw new Error('Invalid or repeated PDF page number');
    }
    seen.add(page);
  }
  if (seen.size !== pageCount || pageCount === 0) throw new Error('Incomplete PDF page inventory');
  return pages.filter(p => p.is_evidence_photo).map(page => ({
    ...page, ...matchEvidence(page, items),
  }));
}

export function checkItemNumbers(values: number[], printed: number[]) {
  const numbers = [...values].sort((a, b) => a - b);
  if (!values.length || numbers.some((item, i) => item !== i + 1) ||
      printed.some(item => !numbers.includes(item))) {
    throw new Error('Missing or duplicate notice items. Compare with the original PDF.');
  }
}

export function periodDays(period?: string | null) {
  const count = period?.trim().match(/^([1-9]\d{0,3})\s+(?:calendar\s+)?days?$/i)?.[1];
  return count ? Number(count) : null;
}

// Only unambiguous calendar periods participate in the existing service-date calculation.
export function deadlineDate(service: string | null, periods: (string | null)[]) {
  if (!service || !/^\d{4}-\d\d-\d\d$/.test(service) || !periods.length) return null;
  const date = new Date(service + 'T00:00:00Z');
  if (isNaN(date.valueOf()) || date.toISOString().slice(0, 10) !== service) return null;
  const days = periods.map(periodDays).filter(d => d !== null);
  if (days.length !== periods.length) return null;
  date.setUTCDate(date.getUTCDate() + Math.min(...days));
  return date.toISOString().slice(0, 10);
}

export function reconcilePages(pages: AnalyzedPage[], pdf: {
  pageCount: number; exhibits: number[]; emptyPages: number[];
}) {
  const byNumber = new Map(pages.map(p => [p.page_number, p]));
  if (pages.length !== byNumber.size || pages.some(p =>
    !Number.isInteger(p.page_number) || p.page_number < 1 || p.page_number > pdf.pageCount)) {
    throw new Error('Unexpected page numbers');
  }
  return Array.from({ length: pdf.pageCount }, (_, i) => {
    const page_number = i + 1;
    const page = byNumber.get(page_number);
    const exhibit = pdf.exhibits.includes(page_number);
    if (pdf.emptyPages.includes(page_number)) {
      return { page_number, is_evidence_photo: false, violation_code: null, description: 'Packet footer' };
    }
    if (exhibit && !page?.is_evidence_photo) {
      return { page_number, is_evidence_photo: true, violation_code: null, description: 'Printed exhibit: verify against PDF' };
    }
    if (!page) throw new Error('Missing PDF page analysis');
    return page;
  });
}

export function verifiedPeriods(
  orders: { item_number: number; violation_code: string; abatement_deadline: string }[],
  rows: { item: number; code: string; days: number | null }[],
) {
  checkItemNumbers(orders.map(o => o.item_number), rows.map(r => r.item));
  return orders.map(order => {
    const printed = rows.filter(row => row.item === order.item_number);
    const term = order.abatement_deadline.trim();
    if (!printed.length) return term;
    const [row] = printed;
    if (printed.length > 1 || citationKey(row.code) !== citationKey(order.violation_code)) {
      throw new Error('Item citation differs from the source PDF');
    }
    if (!row.days) return '';
    const expected = row.days + (row.days === 1 ? ' Day' : ' Days');
    if (!term) return expected;
    return periodDays(term) === row.days ? term : '';
  });
}

type SavedPhoto = {
  id: string; photo_type: string; violation_item_id: string | null; page_number?: number | null;
  metadata?: Record<string, unknown> | null; status?: string; matched_violation_code?: string | null;
};

// Used on historical as well as new cases. A blocked packet must explain what to review.
type SavedItem = Pick<EvidenceItem, 'id'> & Partial<EvidenceItem> & { item_number?: number | null };
export function evidenceIssues(items: SavedItem[], photos: SavedPhoto[], meta: Record<string, unknown>) {
  const issues = new Set<string>();
  const inspectors = photos.filter(p => p.photo_type === 'INSPECTOR');
  const pages = inspectors.map(p => p.page_number);
  const expected = meta.evidence_pages;
  const originalCount = (meta.gemini_page_meta as { evidence_photo_count?: number } | undefined)?.evidence_photo_count;
  if (!items.length || (typeof meta.items_found === 'number' && items.length !== meta.items_found) ||
      (items.some(i => i.item_number != null) && items.map(i => i.item_number ?? 0)
        .sort((a,b) => a-b).some((n,i) => n !== i+1))) {
    issues.add('Check for missing or repeated repair items in the original PDF.');
  }
  if (new Set(pages).size !== pages.length || pages.some(p => !p || p < 1) ||
      (Array.isArray(expected) ? expected.length !== pages.length || expected.some(p => !pages.includes(p))
       : originalCount != null && originalCount !== pages.length)) {
    issues.add('The inspector photos do not match the PDF page inventory.');
  }
  if (inspectors.some(p => !items.some(i => i.id === p.violation_item_id))) {
    issues.add('Assign the unlinked inspector photos in Photos before generating a report.');
  }
  // An older automatic link can be structurally valid but point at the wrong repair.
  // Start a review only for a positive disagreement, never silently remap old photos.
  const candidates = items.map(i => ({
    id: i.id, violation_code: i.violation_code ?? null,
    specific_location: i.specific_location ?? null, task_description: i.task_description ?? null,
  }));
  for (const p of inspectors) {
    if (!p.violation_item_id || p.metadata?.match_reason || !p.matched_violation_code) continue;
    const description = p.metadata?.description;
    if (typeof description !== 'string' || !description.trim()) continue;
    const match = matchEvidence({ violation_code: p.matched_violation_code, description }, candidates);
    if (match.itemId && match.itemId !== p.violation_item_id) {
      issues.add('Review the repair linked to PDF page ' + p.page_number + ' against the original caption.');
    }
  }
  const pairs = new Set<string>();
  for (const p of photos.filter(p => p.photo_type === 'AFTER' && p.status !== 'REJECTED')) {
    const link = p.metadata?.inspector_photo_id;
    const matches = inspectors.filter(i => i.violation_item_id === p.violation_item_id);
    const partner = link ? matches.find(i => i.id === link) : matches[0];
    const key = partner?.id ?? 'legacy:' + p.violation_item_id;
    if ((link && !partner) || (!link && matches.length > 1) || pairs.has(key) ||
        !items.some(i => i.id === p.violation_item_id)) {
      issues.add('Review the before and after photo pairs. Each repair photo needs one matching item.');
    }
    pairs.add(key);
  }
  return [...issues];
}
