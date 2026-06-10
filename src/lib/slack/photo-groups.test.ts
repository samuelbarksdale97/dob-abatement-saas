import { describe, it, expect } from 'vitest';
import { groupInspectorPhotos } from './photo-groups';

const items = [
  { id: 'i1', item_number: 1, violation_code: 'IPMC § 304.13', specific_location: '2nd floor', priority: 'P1', fine: 500, task_description: 'Repair window' },
  { id: 'i2', item_number: 2, violation_code: 'IPMC § 304.13', specific_location: 'basement', priority: 'P2', fine: 1000, task_description: 'Patch wall' },
  { id: 'i3', item_number: 3, violation_code: 'IPMC § 605.1', specific_location: null, priority: null, fine: null, task_description: null },
];

describe('groupInspectorPhotos', () => {
  it('groups by violation_item_id when present (duplicate codes stay separate)', () => {
    const groups = groupInspectorPhotos(
      [
        { page_number: 4, matched_violation_code: 'IPMC § 304.13', violation_item_id: 'i1' },
        { page_number: 5, matched_violation_code: 'IPMC § 304.13', violation_item_id: 'i2' },
      ],
      items,
    );
    expect(groups).toHaveLength(2);
    expect(groups[0].label).toContain('#1');
    expect(groups[0].location).toBe('2nd floor');
    expect(groups[1].location).toBe('basement');
  });

  it('returns groups sorted by item number, not PDF page order', () => {
    // Evidence pages arrive in page order: item 2's photo is on an earlier
    // page than item 1's — output must still read 1, 2, 3.
    const groups = groupInspectorPhotos(
      [
        { page_number: 3, matched_violation_code: 'IPMC § 304.13', violation_item_id: 'i2' },
        { page_number: 4, matched_violation_code: 'IPMC § 605.1', violation_item_id: 'i3' },
        { page_number: 9, matched_violation_code: 'IPMC § 304.13', violation_item_id: 'i1' },
      ],
      items,
    );
    expect(groups.map((g) => g.label)).toEqual([
      '#1 — IPMC § 304.13',
      '#2 — IPMC § 304.13',
      '#3 — IPMC § 605.1',
    ]);
  });

  it('carries fine, priority, and task description onto the group', () => {
    const groups = groupInspectorPhotos(
      [{ page_number: 4, matched_violation_code: 'IPMC § 304.13', violation_item_id: 'i2' }],
      items,
    );
    expect(groups[0]).toMatchObject({
      fine: 1000,
      priority: 'P2',
      taskDescription: 'Patch wall',
    });
  });

  it('falls back to code matching when violation_item_id is null', () => {
    const groups = groupInspectorPhotos(
      [{ page_number: 7, matched_violation_code: 'IPMC § 605.1', violation_item_id: null }],
      items,
    );
    expect(groups).toHaveLength(1);
    expect(groups[0].label).toBe('#3 — IPMC § 605.1');
    expect(groups[0].pageNumbers).toEqual([7]);
  });

  it('sorts unmatched groups after matched items', () => {
    const groups = groupInspectorPhotos(
      [
        { page_number: 9, matched_violation_code: 'IPMC § 999', violation_item_id: null },
        { page_number: 10, matched_violation_code: null, violation_item_id: null },
        { page_number: 2, matched_violation_code: 'IPMC § 605.1', violation_item_id: 'i3' },
      ],
      items,
    );
    expect(groups.map((g) => g.label)).toEqual([
      '#3 — IPMC § 605.1',
      'IPMC § 999 (unmatched)',
      'Additional evidence',
    ]);
  });

  it('skips photos without a page number and dedupes pages within a group', () => {
    const groups = groupInspectorPhotos(
      [
        { page_number: null, matched_violation_code: 'IPMC § 605.1', violation_item_id: 'i3' },
        { page_number: 7, matched_violation_code: 'IPMC § 605.1', violation_item_id: 'i3' },
        { page_number: 7, matched_violation_code: 'IPMC § 605.1', violation_item_id: 'i3' },
      ],
      items,
    );
    expect(groups).toHaveLength(1);
    expect(groups[0].pageNumbers).toEqual([7]);
  });
});
