import { expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { EvidenceReview, LinkEvidence } from '../evidence-review';
import type { Photo, ViolationItem, Violation } from '@/lib/types';

const item = { id: 'wall', item_number: 1, task_description: 'Wall', violation_id: 'v' } as ViolationItem;
const photo = { id: 'p', page_number: 10, photo_type: 'INSPECTOR', violation_item_id: null, violation_id: 'v' } as Photo;
const notice = { id: 'v', parse_status: 'completed', status: 'PARSED' } as Violation;

it('flags an unlinked page and unresolved period with a way to inspect the source', () => {
  render(<EvidenceReview violation={notice} items={[item]} photos={[photo]} pdfUrl="/sample.pdf" />);
  expect(screen.getByText(/unlinked inspector/i)).toBeVisible();
  expect(screen.getByText(/abatement period/i)).toBeVisible();
  expect(screen.getByRole('link')).toHaveAttribute('href', '/sample.pdf');
});

it('requires a positive choice and confirmation before linking a page', async () => {
  const save = vi.fn(async () => {});
  render(<LinkEvidence photo={photo} items={[item]} onSave={save} />);
  const button = screen.getByRole('button', { name: /confirm/i });
  expect(button).toBeDisabled();
  await userEvent.selectOptions(screen.getByRole('combobox'), 'wall');
  expect(save).not.toHaveBeenCalled();
  await userEvent.click(button);
  expect(save).toHaveBeenCalledWith('wall');
});
