/**
 * Grouping of inspector photos (NOI PDF page references) by violation item,
 * for posting as threaded replies under the parse-results message.
 */

export interface InspectorPhotoRow {
  page_number: number | null;
  matched_violation_code: string | null;
  violation_item_id: string | null;
}

export interface ViolationItemRow {
  id: string;
  item_number: number | string | null;
  violation_code: string | null;
  specific_location: string | null;
}

export interface PhotoGroup {
  label: string;
  pageNumbers: number[];
}

export function groupInspectorPhotos(
  photos: InspectorPhotoRow[],
  items: ViolationItemRow[],
): PhotoGroup[] {
  const groups = new Map<string, PhotoGroup>();

  for (const photo of photos) {
    if (photo.page_number == null) continue;

    const item = items.find((it) =>
      photo.violation_item_id
        ? it.id === photo.violation_item_id
        : it.violation_code === photo.matched_violation_code,
    );
    const key = item?.id ?? photo.matched_violation_code ?? 'unmatched';
    const label = item
      ? `#${item.item_number} — ${item.violation_code}${item.specific_location ? ` · ${item.specific_location}` : ''}`
      : photo.matched_violation_code
        ? `${photo.matched_violation_code} (unmatched)`
        : 'Additional evidence';

    const group = groups.get(key) ?? { label, pageNumbers: [] };
    if (!group.pageNumbers.includes(photo.page_number)) {
      group.pageNumbers.push(photo.page_number);
    }
    groups.set(key, group);
  }

  return [...groups.values()];
}
