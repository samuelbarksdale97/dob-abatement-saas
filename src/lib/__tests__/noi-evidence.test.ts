import { describe, expect, it } from 'vitest';
import { matchEvidence, evidenceIssues, verifiedPeriods, reconcilePages, deadlineDate, checkItemNumbers, planEvidence } from '../noi-evidence';

const code = '12-G DCMR § 305.3';
const items = [
  {
    "id": "repair-4",
    "task_description": "Defective surfaces. Corrective action: properly prep and repair wall surfaces. Finish walls smooth, prime and paint with like color"
  },
  {
    "id": "repair-5",
    "task_description": "Defective surfaces at window seal and frame. Corrective action: Strip defective surfaces, prime and paint"
  },
  {
    "id": "repair-6",
    "task_description": "Hole at shower head stem. Corrective action: install the proper escutcheon"
  }
].map(i => ({ ...i, specific_location: 'Bathroom', violation_code: code }));
const photo = { violation_code: code, description: 'Exhibit 2 photo showing bathroom wall defective surfaces' };

describe('NOI inspector photo assignment', () => {
  it('uses the wall note, not the shorter window note under the same citation', () => {
    for (const candidates of [items, [...items].reverse()]) {
      expect(matchEvidence(photo, candidates).itemId).toBe('repair-4');
    }
  });

  it('keeps tied or generic bathroom captions for review, independent of order', () => {
    for (const candidates of [items, [...items].reverse()]) {
      for (const description of ['', 'Photo: bathroom defective surfaces', 'Exhibit 2: repair and paint']) {
        expect(matchEvidence({ ...photo, description }, candidates).itemId).toBeNull();
      }
    }
  });

  it('uses the inspector’s caption and room over a misleading general description', () => {
    const floors = ['Bathroom','Kitchen'].map(location => ({
      id: location, specific_location: location, task_description: 'Repair ' + location + ' floor tiles', violation_code: code,
    }));
    expect(matchEvidence({
      violation_code: '12-G DCMR 305.3', location: 'Kitchen', description: 'Bathroom tiles',
      caption: 'Repair kitchen floor tiles',
    }, floors).itemId).toBe('Kitchen');
    expect(matchEvidence({ ...photo, location: 'Basement' }, items).itemId).toBeNull();
    expect(matchEvidence({ ...photo, violation_code: 'IPMC § 305.3' }, items).itemId).toBeNull();
  });

  it('retains evidence without a readable citation for review, and rejects duplicate page numbers', () => {
    const pages = [{...photo, page_number: 2, is_evidence_photo: true, violation_code: null},
      {...photo, page_number: 1, is_evidence_photo: false}];
    expect(planEvidence(pages, items, 2)).toMatchObject([{page_number: 2, itemId: null, reason: 'missing_code'}]);
    expect(() => planEvidence([pages[0],pages[0]],items,2)).toThrow();
    expect(() => planEvidence([{...pages[0],page_number: 3}],items,2)).toThrow();
  });

  it('rejects extraction starting at 2, missing a last item, or repeating a number', () => {
    for (const input of [[2,3,4,5],[1,2,3,4],[1,2,2,4,5]]) {
      expect(() => checkItemNumbers(input, [1,2,3,4,5])).toThrow();
    }
    expect(() => checkItemNumbers([3,1,2], [])).not.toThrow();
  });

  it('never fabricates 60 days from blank, ambiguous or unsupported time periods', () => {
    expect(deadlineDate('2026-12-31', ['7 Days','60 Days'])).toBe('2027-01-07');
    expect(deadlineDate('2024-02-28', ['1 Day'])).toBe('2024-02-29');
    for (const term of ['', '10 business days', '1-2 Days', '7/12/2026', '0 Days', '7 days if mailed']) {
      expect(deadlineDate('2026-04-12', ['60 Days', term])).toBeNull();
    }
    expect(deadlineDate('2026-02-31', ['7 days'])).toBeNull();
  });

  it('retains a missing printed exhibit without guessing and allows an omitted footer', () => {
    const first = { ...photo, page_number: 1, is_evidence_photo: false };
    const pages = reconcilePages([first], { pageCount: 3, exhibits: [2], emptyPages: [3] });
    expect(planEvidence(pages, items, 3)).toMatchObject([{page_number: 2, itemId: null}]);
    expect(() => reconcilePages([first], { pageCount: 3, exhibits: [2], emptyPages: [] })).toThrow();
  });

  it('checks dated entries against their own printed rows instead of general response periods', () => {
    const extracted = [{item_number:1, violation_code:code, abatement_deadline:''}];
    expect(verifiedPeriods(extracted,[{item:1, code, days:7}])).toEqual(['7 Days']);
    expect(verifiedPeriods([{...extracted[0], abatement_deadline:'60 Days'}],[{item:1,code,days:7}])).toEqual(['']);
    expect(verifiedPeriods([{...extracted[0], abatement_deadline:'7 Calendar Days'}],[{item:1,code,days:null}])).toEqual(['']);
    expect(verifiedPeriods(extracted,[])).toEqual(['']);
    expect(() => verifiedPeriods(extracted,[{item:1,code:'IPMC § 603.1',days:7}])).toThrow();
  });

  it('blocks an incomplete submission or a repair photo paired with a different item', () => {
    const inspector = {id:'p', photo_type:'INSPECTOR',page_number:10,violation_item_id:'repair-4'};
    const after = {id:'a',photo_type:'AFTER',violation_item_id:'repair-5',metadata:{inspector_photo_id:'p'}};
    expect(evidenceIssues(items, [inspector], {evidence_pages:[10]})).toEqual([]);
    expect(evidenceIssues(items, [inspector], {evidence_pages:[10,11]})).not.toEqual([]);
    expect(evidenceIssues(items, [inspector,after], {})).not.toEqual([]);
    expect(evidenceIssues(items, [{ ...inspector, violation_item_id:null }], {})).not.toEqual([]);
    expect(evidenceIssues(items, [], {gemini_page_meta:{evidence_photo_count:6}})).not.toEqual([]);
  });

  it('warns before reusing a legacy wall exhibit already attached to the window', () => {
    const legacy = {id: 'p', photo_type: 'INSPECTOR', page_number: 10, violation_item_id: 'repair-5',
      matched_violation_code: code, metadata: {description: photo.description}};
    expect(evidenceIssues(items, [legacy], {})).toContainEqual(expect.stringMatching(/page 10/i));
    expect(evidenceIssues(items, [{...legacy, metadata: {...legacy.metadata, match_reason: 'manual'}}], {})).toEqual([]);
    expect(evidenceIssues(items, [{...legacy, violation_item_id: 'repair-4'}], {})).toEqual([]);
  });
});
