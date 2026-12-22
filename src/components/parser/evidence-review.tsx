'use client';

import { useState } from 'react';
import { deadlineDate, evidenceIssues } from '@/lib/noi-evidence';
import type { Photo, Violation, ViolationItem } from '@/lib/types';
import { Button } from '@/components/ui/button';

export function needsPeriodReview(violation: Violation, items: ViolationItem[]) {
  return violation.parse_status === 'completed' && (
    violation.parse_metadata?.deadline_review === true ||
    !deadlineDate(violation.date_of_service, items.map(i => i.abatement_deadline))
  );
}

export function EvidenceReview({ violation, items, photos, pdfUrl }: {
  violation: Violation; items: ViolationItem[]; photos: Photo[]; pdfUrl: string | null;
}) {
  if (violation.parse_status !== 'completed') return null;
  const issues = evidenceIssues(items, photos, violation.parse_metadata ?? {});
  if (needsPeriodReview(violation, items)) {
    issues.push('Confirm the abatement period and service date against the original notice.');
  }
  if (!issues.length) return null;
  return (
    <aside role="status" className="mb-5 rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950">
      <strong>Review needed</strong>
      <ul className="my-2 list-disc pl-5">{issues.map(issue => <li key={issue}>{issue}</li>)}</ul>
      {pdfUrl && <a href={pdfUrl} className="underline" target="_blank" rel="noopener noreferrer">Open original PDF</a>}
    </aside>
  );
}

export function LinkEvidence({ photo, items, onSave }: {
  photo: Photo; items: ViolationItem[]; onSave: (itemId: string) => Promise<void>;
}) {
  const [selected, setSelected] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(false);
  const choices = items.filter(i => i.violation_id === photo.violation_id);
  const target = choices.find(i => i.id === selected);
  if (photo.photo_type !== 'INSPECTOR' || photo.violation_item_id || !photo.page_number) return null;
  return (
    <div className="mt-2 max-w-[280px] space-y-2 text-sm">
      <label className="block">PDF page {photo.page_number} · Confirm repair
        <select value={selected} disabled={saving} className="mt-1 w-full rounded border bg-white p-2"
          onChange={event => setSelected(event.target.value)}>
          <option value="">Choose repair item</option>
          {choices.map(i => <option key={i.id} value={i.id}>#{i.item_number} · {i.specific_location} · {i.task_description || i.violation_description}</option>)}
        </select>
      </label>
      {target && <p>{target.violation_code} · {target.task_description || target.violation_description}</p>}
      <Button type="button" size="sm" disabled={!target || saving} onClick={async () => {
        if (!target || saving) return;
        setSaving(true);
        setError(false);
        try { await onSave(target.id); }
        catch { setError(true); }
        finally { setSaving(false); }
      }}>{saving ? 'Saving…' : 'Confirm photo link'}</Button>
      {error && <p role="alert">Could not confirm this link. Refresh the case before trying again.</p>}
    </div>
  );
}
