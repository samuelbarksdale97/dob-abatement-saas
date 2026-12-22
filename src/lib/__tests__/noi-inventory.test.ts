// @vitest-environment node
import { readFileSync } from 'node:fs';
import { it, expect } from 'vitest';
import { inspectNOI } from '../pdf/noi-inventory';

it('cross-checks the 7 printed items and 41 physical exhibit pages of the bundled sample', async () => {
  const doc = await inspectNOI(readFileSync('docs/sample-nois/25NOIR-INS-07709_Owner_Email_45007.pdf'));
  expect(doc.pageCount).toBe(50);
  expect(doc.rows.map(row => row.item)).toEqual([1,2,3,4,5,6,7]);
  expect(doc.rows.map(row => row.days)).toEqual([60,60,60,60,60,60,60]);
  expect(doc.exhibits).toEqual(Array.from({length:41}, (_, i) => i + 9));
});
