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
  priority?: string | null;
  fine?: number | null;
  task_description?: string | null;
}

export interface PhotoGroup {
  /** numeric item number when matched; unmatched groups sort last */
  sortKey: number;
  label: string;
  priority: string | null;
  fine: number | null;
  location: string | null;
  taskDescription: string | null;
  pageNumbers: number[];
}

/**
 * Groups photos by violation item (violation_item_id when matched, falling
 * back to code), carrying the item's fine/priority/location/task so each
 * thread reply can stand on its own. Returned in item-number order — photos
 * arrive in PDF-page order, which is not the order a human reads the items.
 */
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

    let group = groups.get(key);
    if (!group) {
      const itemNumber = item ? Number(item.item_number) : NaN;
      group = item
        ? {
            sortKey: Number.isFinite(itemNumber) ? itemNumber : Number.MAX_SAFE_INTEGER - 2,
            label: `#${item.item_number} — ${item.violation_code}`,
            priority: item.priority ?? null,
            fine: item.fine ?? null,
            location: item.specific_location,
            taskDescription: item.task_description ?? null,
            pageNumbers: [],
          }
        : {
            sortKey: photo.matched_violation_code
              ? Number.MAX_SAFE_INTEGER - 1
              : Number.MAX_SAFE_INTEGER,
            label: photo.matched_violation_code
              ? `${photo.matched_violation_code} (unmatched)`
              : 'Additional evidence',
            priority: null,
            fine: null,
            location: null,
            taskDescription: null,
            pageNumbers: [],
          };
      groups.set(key, group);
    }
    if (!group.pageNumbers.includes(photo.page_number)) {
      group.pageNumbers.push(photo.page_number);
    }
  }

  return [...groups.values()].sort(
    (a, b) => a.sortKey - b.sortKey || a.label.localeCompare(b.label),
  );
}
