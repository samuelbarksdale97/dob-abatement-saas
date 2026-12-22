import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import { ParseProgress } from '../parse-progress';

const { single } = vi.hoisted(() => ({ single: vi.fn() }));

vi.mock('@/lib/supabase/client', () => ({
  createClient: () => ({
    from: () => ({ select: () => ({ eq: () => ({ single }) }) }),
    channel: () => ({ on: vi.fn().mockReturnThis(), subscribe: vi.fn() }),
    removeChannel: vi.fn(),
  }),
}));

const pending = {
  parse_status: 'pending',
  parse_metadata: {
    steps: ['ai_parse', 'insert_records', 'analyze_pages', 'match_photos', 'complete']
      .map(step => ({ step, status: 'pending' })),
  },
};

describe('NOI job progress when no worker responds', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.resetAllMocks();
  });

  it('stops spinning and explains how to check the saved upload', async () => {
    vi.useFakeTimers();
    single.mockResolvedValue({ data: pending, error: null });
    const onComplete = vi.fn();
    const { container } = render(<ParseProgress violationId="saved-upload" onComplete={onComplete} />);
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(screen.getByText('Preparing to process...')).toBeInTheDocument();
    await act(() => vi.advanceTimersByTimeAsync(6 * 60_000));
    expect(single.mock.calls.length).toBeGreaterThan(1);
    expect(onComplete).not.toHaveBeenCalled();
    expect(screen.queryByText('Preparing to process...')).not.toBeInTheDocument();
    expect(container.querySelector('.animate-spin')).toBeNull();
    expect(screen.getByRole('button', { name: /check status/i })).toBeInTheDocument();
    const stoppedAt = single.mock.calls.length;
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    expect(single).toHaveBeenCalledTimes(stoppedAt);
    single.mockResolvedValue({ data: { ...pending, parse_status: 'completed' }, error: null });
    await act(async () => screen.getByRole('button', { name: /check status/i }).click());
    await act(() => vi.advanceTimersByTimeAsync(2000));
    expect(onComplete).toHaveBeenCalledTimes(1);
  });

  it('stops on repeated status read errors', async () => {
    vi.useFakeTimers();
    single.mockRejectedValue(new Error('offline'));
    render(<ParseProgress violationId="saved-upload" onComplete={vi.fn()} />);
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    expect(screen.getByRole('button', { name: /check status/i })).toBeInTheDocument();
  });

  it('does not animate a stale running step after a worker failure', async () => {
    single.mockResolvedValue({ data: {
      parse_status: 'failed',
      parse_metadata: { steps: [{ step: 'ai_parse', status: 'running' }] },
    } });
    const { container } = render(<ParseProgress violationId="saved-upload" onComplete={vi.fn()} />);
    expect(await screen.findByText('Parse Failed')).toBeInTheDocument();
    expect(container.querySelector('.animate-spin')).toBeNull();
  });
});
