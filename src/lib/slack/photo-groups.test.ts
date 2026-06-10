import { describe, it, expect } from 'vitest';
import { groupInspectorPhotos } from './photo-groups';

const items = [
  { id: 'i1', item_number: 1, violation_code: 'IPMC § 304.13', specific_location: '2nd floor' },
  { id: 'i2', item_number: 2, violation_code: 'IPMC § 304.13', specific_location: 'basement' },
  { id: 'i3', item_number: 3, violation_code: 'IPMC § 605.1', specific_location: null },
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
    expect(groups[0].label).toContain('2nd floor');
    expect(groups[1].label).toContain('basement');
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

  it('labels photos with no match at all as additional evidence', () => {
    const groups = groupInspectorPhotos(
      [
        { page_number: 9, matched_violation_code: 'IPMC § 999', violation_item_id: null },
        { page_number: 10, matched_violation_code: null, violation_item_id: null },
      ],
      items,
    );
    expect(groups.map((g) => g.label)).toEqual(['IPMC § 999 (unmatched)', 'Additional evidence']);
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
