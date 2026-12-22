import { describe, it, expect, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { toast } from 'sonner';
import { GeneratePdfButton } from '../generate-pdf-button';
import type { Photo, ViolationItem, Violation } from '@/lib/types';

vi.mock('sonner', () => ({ toast: { error: vi.fn() } }));
vi.mock('@/lib/pdf/prepare-images', () => ({}));
vi.mock('@/lib/supabase/client', () => ({ createClient: () => { throw new Error('Unexpected fetch'); } }));

describe('Submission evidence', () => {
  it('refuses an incomplete packet before requesting signatures or photos', async () => {
    render(<GeneratePdfButton violation={{ parse_metadata: { evidence_pages: [9,10] } } as unknown as Violation}
      items={[{ id: 'wall', item_number: 1 } as ViolationItem]}
      photos={[{ id: 'p9', photo_type: 'INSPECTOR', page_number: 9, violation_item_id: 'wall' } as Photo]}
      pdfUrl={null} />);
    await userEvent.click(screen.getByRole('button', {name: /generate submission/i}));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(expect.stringContaining('inventory')));
  });
});
