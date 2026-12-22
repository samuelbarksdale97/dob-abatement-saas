import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import ContractorViewPage from '../page';

vi.mock('next/navigation', () => ({ useParams: () => ({ token: 'renewed' }) }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it('keeps the exact inspector pairing even if both preview sources are unavailable', async () => {
  const user = userEvent.setup();
  const photos = ['first', 'second'].map((id, i) => ({
    id, photo_type: 'INSPECTOR', violation_item_id: 'bath', page_number: 9 + i,
  }));
  const fetch = vi.fn()
    .mockResolvedValueOnce(Response.json({
      work_order: { id: 'order', status: 'COMPLETED' }, violation: { notice_id: 'demo' },
      items: [{ id: 'bath', item_number: 1 }], photos, pdf_url: null,
    }))
    .mockResolvedValueOnce(Response.json({ photo: { id: 'added' }, signed_url: '/test-photo' }));
  vi.stubGlobal('fetch', fetch);
  render(<ContractorViewPage />);
  const inputs = await screen.findAllByTestId('photo-input');
  expect(inputs).toHaveLength(2);
  await user.upload(inputs[1], new File(['photo'], 'test.jpg', { type: 'image/jpeg' }));
  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
  expect(fetch.mock.calls[1][0]).toBe('/api/contractor/renewed/photos');
  expect(fetch.mock.calls[1][1].body.get('inspector_photo_id')).toBe('second');
  expect(await screen.findByText('1 / 2')).toBeInTheDocument();
});

it('tells someone with an expired link how to get another without revealing order details', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ error: 'Invalid or expired token' }, { status: 401 })));
  render(<ContractorViewPage />);
  expect(await screen.findByText(/ask your property manager/i)).toBeInTheDocument();
  expect(screen.queryByTestId('photo-input')).toBeNull();
});
