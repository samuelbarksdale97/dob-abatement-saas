import { describe, it, expect } from 'vitest';
import {
  buildParseResultBlocks,
  buildItemPhotoBlocks,
  buildAssignContractorModal,
  buildAppHomeView,
  ASSIGN_CONTRACTOR_ACTION_ID,
} from './blocks';

const violation = {
  noticeId: 'NOI-2026-0412',
  respondent: 'Yoke Management',
  infractionAddress: '125 Court St',
  totalFines: 4250,
  abatementDeadline: '2026-07-01',
};

describe('buildParseResultBlocks', () => {
  it('includes an assign-contractor button when violationId is provided', () => {
    const blocks = buildParseResultBlocks(violation, [], 0, 'https://x/d/1', 'v-123');
    const actions = blocks.find((b) => b.type === 'actions') as {
      elements: Array<{ action_id: string; value: string }>;
    };
    expect(actions).toBeDefined();
    expect(actions.elements[0].action_id).toBe(ASSIGN_CONTRACTOR_ACTION_ID);
    expect(actions.elements[0].value).toBe('v-123');
  });

  it('omits the button without a violationId (failure/duplicate cards reuse builder)', () => {
    const blocks = buildParseResultBlocks(violation, [], 0, 'https://x/d/1');
    expect(blocks.find((b) => b.type === 'actions')).toBeUndefined();
  });

  it('stays under Slack 50-block cap even with many items', () => {
    const items = Array.from({ length: 40 }, (_, i) => ({
      itemNumber: i + 1,
      violationCode: `IPMC § ${i}`,
      priority: 'P2',
      taskDescription: 'Fix it',
      specificLocation: null,
      fine: 100,
    }));
    const blocks = buildParseResultBlocks(violation, items, 3, 'https://x/d/1', 'v-1');
    expect(blocks.length).toBeLessThanOrEqual(50);
  });
});

describe('buildItemPhotoBlocks', () => {
  it('renders one image block per photo, capped at 4', () => {
    const photos = Array.from({ length: 6 }, (_, i) => ({
      url: `https://signed.example/p${i}.png`,
      altText: `photo ${i}`,
    }));
    const blocks = buildItemPhotoBlocks({ label: '#1 — IPMC § 304.13', photos });
    expect(blocks.filter((b) => b.type === 'image')).toHaveLength(4);
    const overflow = blocks.find((b) => b.type === 'context');
    expect(JSON.stringify(overflow)).toContain('2 more');
  });

  it('shows the fine, priority, location, and task next to the photos', () => {
    const blocks = buildItemPhotoBlocks({
      label: '#2 — IPMC § 304.13',
      fine: 1000,
      priority: 'P2',
      location: 'basement',
      taskDescription: 'Patch and paint the damaged wall section.',
      photos: [{ url: 'https://signed.example/p.png', altText: 'photo' }],
    });
    const header = JSON.stringify(blocks[0]);
    expect(header).toContain('$1,000 fine');
    expect(header).toContain('P2');
    expect(header).toContain('basement');
    expect(header).toContain('Patch and paint');
  });

  it('omits missing fields without leaving separators behind', () => {
    const blocks = buildItemPhotoBlocks({
      label: '#3 — IPMC § 605.1',
      photos: [{ url: 'https://signed.example/p.png', altText: 'photo' }],
    });
    const text = (blocks[0] as { text: { text: string } }).text.text;
    expect(text).toBe('*#3 — IPMC § 605.1*');
  });
});

describe('buildAssignContractorModal', () => {
  const contractors = [
    { name: 'Bob Builders', email: 'bob@build.com', phone: '555-1234' },
    { name: 'Acme Repair', email: 'ops@acme.com' },
  ];

  it('offers existing contractors as select options carrying contact info', () => {
    const view = buildAssignContractorModal(contractors, '125 Court St', '{"violationId":"v-1"}');
    const select = view.blocks.find((b) => 'block_id' in b && b.block_id === 'contractor_select_block') as {
      element: { options: Array<{ value: string }> };
    };
    expect(select).toBeDefined();
    expect(JSON.parse(select.element.options[0].value)).toMatchObject({
      name: 'Bob Builders',
      email: 'bob@build.com',
    });
    expect(view.private_metadata).toBe('{"violationId":"v-1"}');
  });

  it('still offers new-contractor inputs when no contractors exist', () => {
    const view = buildAssignContractorModal([], '125 Court St', '{}');
    const ids = view.blocks.map((b) => ('block_id' in b ? b.block_id : null));
    expect(ids).not.toContain('contractor_select_block');
    expect(ids).toContain('new_contractor_name_block');
    expect(ids).toContain('new_contractor_email_block');
    expect(ids).toContain('due_date_block');
  });
});

describe('buildAppHomeView', () => {
  it('summarizes statuses, deadlines, and work orders', () => {
    const view = buildAppHomeView({
      statusCounts: { PARSED: 2, IN_PROGRESS: 1 },
      upcomingDeadlines: [
        { noticeId: 'N-1', address: '125 Court St', deadline: '2026-07-01', status: 'IN_PROGRESS' },
      ],
      activeWorkOrders: [
        { contractorName: 'Bob Builders', address: '125 Court St', status: 'IN_PROGRESS', dueDate: '2026-06-25' },
      ],
      dashboardUrl: 'https://yoke.nexark.ai/dashboard',
    });
    expect(view.type).toBe('home');
    const text = JSON.stringify(view.blocks);
    expect(text).toContain('Needs contractor');
    expect(text).toContain('2026-07-01');
    expect(text).toContain('Bob Builders');
    expect(text).toContain('yoke.nexark.ai/dashboard');
  });

  it('shows an all-clear state when nothing is active', () => {
    const view = buildAppHomeView({
      statusCounts: {},
      upcomingDeadlines: [],
      activeWorkOrders: [],
      dashboardUrl: 'https://x',
    });
    expect(JSON.stringify(view.blocks)).toContain('all clear');
  });
});
