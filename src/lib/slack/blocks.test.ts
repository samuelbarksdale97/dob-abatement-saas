import { describe, it, expect } from 'vitest';
import {
  buildParseResultBlocks,
  buildItemPhotoBlocks,
  buildAssignContractorModal,
  buildContractorPhotosBlocks,
  buildProgressBlocks,
  buildSubmissionReviewModal,
  buildReportDeliveredBlocks,
  buildAppHomeView,
  ASSIGN_CONTRACTOR_ACTION_ID,
  CONTRACTOR_CHANGE_ACTION_ID,
  GENERATE_REPORT_ACTION_ID,
  MARK_SUBMITTED_ACTION_ID,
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

  it('collapses chooser + new-contractor fields once a contractor is selected', () => {
    const view = buildAssignContractorModal(contractors, '125 Court St', '{}', {
      selected: { name: 'Bob Builders', email: 'bob@build.com' },
      initialDueDate: '2026-06-25',
      initialNotes: 'side door code 4421',
    });
    const ids = view.blocks.map((b) => ('block_id' in b ? b.block_id : null));
    expect(ids).not.toContain('contractor_select_block');
    expect(ids).not.toContain('new_contractor_name_block');
    expect(ids).toContain('selected_contractor_block');
    expect(ids).toContain('due_date_block');

    const json = JSON.stringify(view.blocks);
    expect(json).toContain('Bob Builders');
    expect(json).toContain(CONTRACTOR_CHANGE_ACTION_ID); // escape hatch
    expect(json).toContain('2026-06-25'); // due date carried over
    expect(json).toContain('side door code 4421'); // notes carried over
  });
});

describe('buildContractorPhotosBlocks', () => {
  it('shows progress count and inlines the photos with item titles', () => {
    const blocks = buildContractorPhotosBlocks({
      contractorName: 'Bob Builders',
      violationLabel: '125 Court St (NOI-1)',
      itemsWithAfter: 2,
      totalItems: 5,
      photos: [
        { url: 'https://signed.example/a.jpg', title: '#1 — IPMC § 304.13 · AFTER' },
        { url: 'https://signed.example/b.jpg', title: '#2 — IPMC § 304.13 · BEFORE' },
      ],
      dashboardUrl: 'https://x/d/1',
    });
    expect(JSON.stringify(blocks[0])).toContain('2 of 5');
    const images = blocks.filter((b) => b.type === 'image');
    expect(images).toHaveLength(2);
    expect(JSON.stringify(images[0])).toContain('AFTER');
  });

  it('caps inline photos at 4 and notes the overflow', () => {
    const photos = Array.from({ length: 7 }, (_, i) => ({
      url: `https://signed.example/${i}.jpg`,
      title: `photo ${i}`,
    }));
    const blocks = buildContractorPhotosBlocks({
      contractorName: 'Bob',
      violationLabel: 'x',
      itemsWithAfter: 1,
      totalItems: 5,
      photos,
      dashboardUrl: 'https://x',
    });
    expect(blocks.filter((b) => b.type === 'image')).toHaveLength(4);
    expect(JSON.stringify(blocks)).toContain('3 more in this batch');
  });
});

describe('submission report flow blocks', () => {
  it('offers the generate-report button only on COMPLETED status posts', () => {
    const withButton = buildProgressBlocks({
      kind: 'status', contractorName: 'Bob', violationLabel: 'x',
      detail: 'done', dashboardUrl: 'https://x', offerReportForViolationId: 'v-9',
    });
    const actions = withButton.find((b) => b.type === 'actions') as {
      elements: Array<{ action_id: string; value: string }>;
    };
    expect(actions.elements[0].action_id).toBe(GENERATE_REPORT_ACTION_ID);
    expect(actions.elements[0].value).toBe('v-9');

    const without = buildProgressBlocks({
      kind: 'status', contractorName: 'Bob', violationLabel: 'x',
      detail: 'started', dashboardUrl: 'https://x',
    });
    expect(without.find((b) => b.type === 'actions')).toBeUndefined();
  });

  it('review modal prefills contact fields and warns on partial photo coverage', () => {
    const view = buildSubmissionReviewModal({
      violationLabel: '125 Court St',
      noiNumber: 'NOI-1',
      itemCount: 5,
      itemsWithAfter: 3,
      contact: { name: 'Chris', company: 'Yoke', email: 'c@yoke.com', phone: null },
      privateMetadata: '{"violationId":"v-9"}',
    });
    const json = JSON.stringify(view);
    expect(json).toContain('3 of 5');
    expect(json).toContain(':warning:');
    expect(json).toContain('Chris');
    expect(view.private_metadata).toBe('{"violationId":"v-9"}');
  });

  it('delivered blocks carry the mark-submitted button with violation + pdf ref', () => {
    const blocks = buildReportDeliveredBlocks({
      violationLabel: '125 Court St',
      pageCount: 6,
      buttonValue: '{"violationId":"v-9","pdfPath":"v-9/s.pdf"}',
      dashboardUrl: 'https://x',
    });
    const actions = blocks.find((b) => b.type === 'actions') as {
      elements: Array<{ action_id: string; value: string }>;
    };
    expect(actions.elements[0].action_id).toBe(MARK_SUBMITTED_ACTION_ID);
    expect(JSON.parse(actions.elements[0].value).pdfPath).toBe('v-9/s.pdf');
  });
});

describe('buildAppHomeView', () => {
  it('summarizes statuses, deadlines, and work orders', () => {
    const view = buildAppHomeView({
      statusCounts: { PARSED: 2, IN_PROGRESS: 1 },
      buildings: [],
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

  it('shows per-building progress, unit multiplicity, and overdue flags', () => {
    const view = buildAppHomeView({
      statusCounts: { PARSED: 4 },
      buildings: [
        {
          address: '125 Court St',
          totalCount: 5,
          completedCount: 3,
          totalFines: 12400,
          nextDeadline: '2026-05-01',
          overdue: true,
          unitSummaries: ['Unit 2B × 2', 'Unit 4A'],
        },
        {
          address: '88 Pine Ave',
          totalCount: 1,
          completedCount: 0,
          totalFines: 0,
          nextDeadline: '2026-08-01',
          overdue: false,
          unitSummaries: [],
        },
      ],
      upcomingDeadlines: [],
      activeWorkOrders: [],
      dashboardUrl: 'https://x',
    });
    const text = JSON.stringify(view.blocks);
    expect(text).toContain('By building');
    expect(text).toContain('3/5 completed');
    expect(text).toContain('🟩🟩🟩⬜⬜'); // 3 of 5 filled, green = done
    expect(text).toContain('OVERDUE — was due 2026-05-01');
    expect(text).toContain('$12,400 in fines');
    expect(text).toContain('Unit 2B × 2');
    expect(text).toContain('88 Pine Ave');
    expect(text).toContain('0/1 completed');
    expect(text).toContain('next deadline *2026-08-01*'); // future date: no alarm
  });

  it('shows an all-clear state when nothing is active', () => {
    const view = buildAppHomeView({
      statusCounts: {},
      buildings: [],
      upcomingDeadlines: [],
      activeWorkOrders: [],
      dashboardUrl: 'https://x',
    });
    expect(JSON.stringify(view.blocks)).toContain('all clear');
  });

  it('always leads with an upload-NOI button that explains the workflow', () => {
    const view = buildAppHomeView({
      statusCounts: {},
      buildings: [],
      upcomingDeadlines: [],
      activeWorkOrders: [],
      dashboardUrl: 'https://x',
    });
    const actions = view.blocks.find((b) => b.type === 'actions') as {
      elements: Array<{ action_id: string }>;
    };
    expect(actions.elements[0].action_id).toBe('upload_noi_from_home');
    const text = JSON.stringify(view.blocks);
    expect(text).toContain('Upload a new NOI');
    expect(text).toContain('whole workflow kicks off automatically');
  });
});
