import type { View, KnownBlock } from '@slack/web-api';
import { NOI_FILE_INPUT_ACTION_ID, NOI_UPLOAD_MODAL_CALLBACK_ID } from './payload';

export const ASSIGN_CONTRACTOR_ACTION_ID = 'assign_contractor';
export const ASSIGN_CONTRACTOR_MODAL_CALLBACK_ID = 'assign_contractor_modal';

/**
 * Modal opened by /noi — a single file_input that accepts one NOI PDF.
 * private_metadata carries the channel the command was invoked from so the
 * view_submission handler knows where to post results.
 */
export function buildNoiUploadModal(privateMetadata: string): View {
  return {
    type: 'modal',
    callback_id: NOI_UPLOAD_MODAL_CALLBACK_ID,
    private_metadata: privateMetadata,
    title: { type: 'plain_text', text: 'Upload NOI' },
    submit: { type: 'plain_text', text: 'Parse it' },
    close: { type: 'plain_text', text: 'Cancel' },
    blocks: [
      {
        type: 'input',
        block_id: 'noi_file_block',
        label: { type: 'plain_text', text: 'Notice of Infraction (PDF)' },
        element: {
          type: 'file_input',
          action_id: NOI_FILE_INPUT_ACTION_ID,
          filetypes: ['pdf'],
          max_files: 1,
        },
      },
      {
        type: 'context',
        elements: [
          {
            type: 'mrkdwn',
            text: 'The PDF is parsed with AI — violations, deadlines, and inspector photos will post back to this channel.',
          },
        ],
      },
    ],
  };
}

export function buildParseStartedBlocks(filename: string): KnownBlock[] {
  return [
    {
      type: 'section',
      text: {
        type: 'mrkdwn',
        text: `:page_facing_up: Parsing *${filename}*… I'll post the violations here when it's done (usually 1–2 minutes).`,
      },
    },
  ];
}

export interface ParsedViolationSummary {
  noticeId: string | null;
  respondent: string | null;
  infractionAddress: string | null;
  totalFines: number | null;
  abatementDeadline: string | null;
}

export interface ParsedItemSummary {
  itemNumber: number | string | null;
  violationCode: string | null;
  priority: string | null;
  taskDescription: string | null;
  specificLocation: string | null;
  fine: number | null;
}

const MAX_ITEMS_SHOWN = 10; // keep well under Slack's 50-block message cap

export function buildParseResultBlocks(
  violation: ParsedViolationSummary,
  items: ParsedItemSummary[],
  photoCount: number,
  dashboardUrl: string,
  violationId?: string,
): KnownBlock[] {
  const money = (n: number | null) =>
    n == null ? '—' : `$${n.toLocaleString('en-US')}`;

  const blocks: KnownBlock[] = [
    {
      type: 'header',
      text: { type: 'plain_text', text: `✅ NOI parsed — ${violation.noticeId ?? 'no notice #'}` },
    },
    {
      type: 'section',
      fields: [
        { type: 'mrkdwn', text: `*Respondent:*\n${violation.respondent ?? '—'}` },
        { type: 'mrkdwn', text: `*Address:*\n${violation.infractionAddress ?? '—'}` },
        { type: 'mrkdwn', text: `*Total fines:*\n${money(violation.totalFines)}` },
        { type: 'mrkdwn', text: `*Abatement deadline:*\n${violation.abatementDeadline ?? '—'}` },
      ],
    },
    { type: 'divider' },
  ];

  for (const item of items.slice(0, MAX_ITEMS_SHOWN)) {
    const priority = item.priority ? ` · *${item.priority}*` : '';
    const fine = item.fine != null ? ` · ${money(item.fine)}` : '';
    const location = item.specificLocation ? `\n_${item.specificLocation}_` : '';
    blocks.push({
      type: 'section',
      text: {
        type: 'mrkdwn',
        text: `*#${item.itemNumber ?? '?'} — ${item.violationCode ?? 'unknown code'}*${priority}${fine}\n${item.taskDescription ?? ''}${location}`,
      },
    });
  }

  if (items.length > MAX_ITEMS_SHOWN) {
    blocks.push({
      type: 'context',
      elements: [
        { type: 'mrkdwn', text: `…and ${items.length - MAX_ITEMS_SHOWN} more items.` },
      ],
    });
  }

  blocks.push({ type: 'divider' });
  blocks.push({
    type: 'context',
    elements: [
      {
        type: 'mrkdwn',
        text: `${items.length} violation item${items.length === 1 ? '' : 's'} · ${photoCount} inspector photo${photoCount === 1 ? '' : 's'} matched · <${dashboardUrl}|Open in dashboard>`,
      },
    ],
  });

  if (violationId) {
    blocks.push({
      type: 'actions',
      elements: [
        {
          type: 'button',
          style: 'primary',
          action_id: ASSIGN_CONTRACTOR_ACTION_ID,
          text: { type: 'plain_text', text: '🔧 Assign contractor' },
          value: violationId,
        },
      ],
    });
  }

  return blocks;
}

// ---------------------------------------------------------------------------
// Inspector-photo thread replies (posted under the parse-result message)
// ---------------------------------------------------------------------------

export interface ItemPhotoGroup {
  label: string; // e.g. "#3 — IPMC § 304.13"
  priority?: string | null;
  fine?: number | null;
  location?: string | null;
  taskDescription?: string | null;
  photos: Array<{ url: string; altText: string }>;
}

const MAX_PHOTOS_PER_ITEM = 4;

/**
 * One thread reply per violation item that has matched inspector photos —
 * keeps each photo visually attached to the violation it documents without
 * blowing past Block Kit's one-image-per-block / 50-blocks-per-message caps.
 * Carries the item's fine/priority/location/task so the reply stands on its
 * own: look at the photo, see what it costs and what has to be done.
 */
export function buildItemPhotoBlocks(group: ItemPhotoGroup): KnownBlock[] {
  const money = (n: number) => `$${n.toLocaleString('en-US')}`;

  const headlineParts = [`*${group.label}*`];
  if (group.fine != null) headlineParts.push(`*${money(group.fine)} fine*`);
  if (group.priority) headlineParts.push(group.priority);
  if (group.location) headlineParts.push(group.location);

  let text = headlineParts.join('  ·  ');
  if (group.taskDescription) text += `\n${group.taskDescription}`;

  const blocks: KnownBlock[] = [
    { type: 'section', text: { type: 'mrkdwn', text: text.slice(0, 3000) } },
  ];
  for (const photo of group.photos.slice(0, MAX_PHOTOS_PER_ITEM)) {
    blocks.push({
      type: 'image',
      image_url: photo.url,
      alt_text: photo.altText,
    });
  }
  if (group.photos.length > MAX_PHOTOS_PER_ITEM) {
    blocks.push({
      type: 'context',
      elements: [
        { type: 'mrkdwn', text: `…${group.photos.length - MAX_PHOTOS_PER_ITEM} more in the dashboard.` },
      ],
    });
  }
  return blocks;
}

// ---------------------------------------------------------------------------
// Assign-contractor modal
// ---------------------------------------------------------------------------

export interface ContractorOption {
  name: string;
  email: string;
  phone?: string | null;
}

export const CONTRACTOR_SELECT_ACTION_ID = 'contractor_select';
export const CONTRACTOR_CHANGE_ACTION_ID = 'contractor_change';

export interface AssignModalOptions {
  /** When set, the modal collapses to a confirmation of this contractor */
  selected?: ContractorOption | null;
  initialDueDate?: string | null;
  initialNotes?: string | null;
}

export function buildAssignContractorModal(
  contractors: ContractorOption[],
  violationLabel: string,
  privateMetadata: string,
  opts: AssignModalOptions = {},
): View {
  const blocks: KnownBlock[] = [
    {
      type: 'section',
      text: { type: 'mrkdwn', text: `Assigning a contractor to *${violationLabel}*.\nThey'll get an email with a secure link to view the work order and upload repair photos — no Slack or login needed on their end.` },
    },
  ];

  if (opts.selected) {
    // A contractor is picked: collapse the chooser + new-contractor fields
    // down to a confirmation with an escape hatch.
    blocks.push({
      type: 'section',
      block_id: 'selected_contractor_block',
      text: {
        type: 'mrkdwn',
        text: `:bust_in_silhouette: Assigning to *${opts.selected.name}* (${opts.selected.email})`,
      },
      accessory: {
        type: 'button',
        action_id: CONTRACTOR_CHANGE_ACTION_ID,
        text: { type: 'plain_text', text: 'Change' },
      },
    });
  } else {
    if (contractors.length > 0) {
      blocks.push({
        type: 'input',
        block_id: 'contractor_select_block',
        optional: true,
        dispatch_action: true,
        label: { type: 'plain_text', text: 'Choose an existing contractor' },
        element: {
          type: 'static_select',
          action_id: CONTRACTOR_SELECT_ACTION_ID,
          placeholder: { type: 'plain_text', text: 'Select a contractor' },
          options: contractors.slice(0, 100).map((c) => ({
            text: { type: 'plain_text' as const, text: `${c.name} (${c.email})`.slice(0, 75) },
            value: JSON.stringify({ name: c.name, email: c.email, phone: c.phone ?? null }).slice(0, 2000),
          })),
        },
      });
      blocks.push({
        type: 'context',
        elements: [{ type: 'mrkdwn', text: '— or add a new contractor below —' }],
      });
    }

    blocks.push(
      {
        type: 'input',
        block_id: 'new_contractor_name_block',
        optional: true,
        label: { type: 'plain_text', text: 'New contractor name' },
        element: { type: 'plain_text_input', action_id: 'new_contractor_name' },
      },
      {
        type: 'input',
        block_id: 'new_contractor_email_block',
        optional: true,
        label: { type: 'plain_text', text: 'New contractor email' },
        element: { type: 'plain_text_input', action_id: 'new_contractor_email' },
      },
      {
        type: 'input',
        block_id: 'new_contractor_phone_block',
        optional: true,
        label: { type: 'plain_text', text: 'Phone (optional)' },
        element: { type: 'plain_text_input', action_id: 'new_contractor_phone' },
      },
    );
  }

  blocks.push(
    {
      type: 'input',
      block_id: 'due_date_block',
      optional: true,
      label: { type: 'plain_text', text: 'Repair due date' },
      element: {
        type: 'datepicker',
        action_id: 'due_date',
        ...(opts.initialDueDate ? { initial_date: opts.initialDueDate } : {}),
      },
    },
    {
      type: 'input',
      block_id: 'notes_block',
      optional: true,
      label: { type: 'plain_text', text: 'Notes for the contractor' },
      element: {
        type: 'plain_text_input',
        action_id: 'notes',
        multiline: true,
        ...(opts.initialNotes ? { initial_value: opts.initialNotes } : {}),
      },
    },
  );

  return {
    type: 'modal',
    callback_id: ASSIGN_CONTRACTOR_MODAL_CALLBACK_ID,
    private_metadata: privateMetadata,
    title: { type: 'plain_text', text: 'Assign contractor' },
    submit: { type: 'plain_text', text: 'Assign & send link' },
    close: { type: 'plain_text', text: 'Cancel' },
    blocks,
  };
}

export function buildWorkOrderConfirmBlocks(params: {
  contractorName: string;
  contractorEmail: string;
  violationLabel: string;
  dueDate: string | null;
  dashboardUrl: string;
}): KnownBlock[] {
  return [
    {
      type: 'section',
      text: {
        type: 'mrkdwn',
        text: `:hammer_and_wrench: *${params.contractorName}* has been assigned to *${params.violationLabel}*.\nThey've been emailed a secure work-order link (valid 30 days)${params.dueDate ? ` — repairs due *${params.dueDate}*` : ''}.`,
      },
    },
    {
      type: 'context',
      elements: [
        {
          type: 'mrkdwn',
          text: `Sent to ${params.contractorEmail} · progress updates will post here automatically · <${params.dashboardUrl}|view in dashboard>`,
        },
      ],
    },
  ];
}

// ---------------------------------------------------------------------------
// Contractor progress updates
// ---------------------------------------------------------------------------

export function buildProgressBlocks(params: {
  kind: 'status' | 'photos';
  contractorName: string;
  violationLabel: string;
  detail: string;
  dashboardUrl: string;
}): KnownBlock[] {
  const emoji = params.kind === 'photos' ? ':camera_with_flash:' : ':construction:';
  return [
    {
      type: 'section',
      text: {
        type: 'mrkdwn',
        text: `${emoji} *${params.contractorName}* — ${params.violationLabel}\n${params.detail}`,
      },
    },
    {
      type: 'context',
      elements: [
        { type: 'mrkdwn', text: `<${params.dashboardUrl}|Review in dashboard>` },
      ],
    },
  ];
}

const MAX_PROGRESS_PHOTOS = 4;

/**
 * Contractor photo-upload update with the photos inline, so the team sees
 * the actual work in the channel the moment it lands (one debounced message
 * per upload burst).
 */
export function buildContractorPhotosBlocks(params: {
  contractorName: string;
  violationLabel: string;
  itemsWithAfter: number;
  totalItems: number;
  photos: Array<{ url: string; title: string }>;
  dashboardUrl: string;
}): KnownBlock[] {
  const blocks: KnownBlock[] = [
    {
      type: 'section',
      text: {
        type: 'mrkdwn',
        text: `:camera_with_flash: *${params.contractorName}* uploaded repair photos — *${params.violationLabel}*\n*${params.itemsWithAfter} of ${params.totalItems}* items now have AFTER photos.`,
      },
    },
  ];

  for (const photo of params.photos.slice(0, MAX_PROGRESS_PHOTOS)) {
    blocks.push({
      type: 'image',
      image_url: photo.url,
      title: { type: 'plain_text', text: photo.title.slice(0, 2000) },
      alt_text: photo.title.slice(0, 2000),
    });
  }
  if (params.photos.length > MAX_PROGRESS_PHOTOS) {
    blocks.push({
      type: 'context',
      elements: [
        { type: 'mrkdwn', text: `…and ${params.photos.length - MAX_PROGRESS_PHOTOS} more in this batch.` },
      ],
    });
  }

  blocks.push({
    type: 'context',
    elements: [
      { type: 'mrkdwn', text: `<${params.dashboardUrl}|Review all photos in dashboard>` },
    ],
  });

  return blocks;
}

// ---------------------------------------------------------------------------
// App Home snapshot
// ---------------------------------------------------------------------------

export interface AppHomeData {
  statusCounts: Record<string, number>;
  upcomingDeadlines: Array<{
    noticeId: string | null;
    address: string | null;
    deadline: string;
    status: string;
  }>;
  activeWorkOrders: Array<{
    contractorName: string;
    address: string | null;
    status: string;
    dueDate: string | null;
  }>;
  dashboardUrl: string;
}

const STATUS_LABELS: Array<{ key: string; label: string }> = [
  { key: 'PARSING', label: '⏳ Parsing' },
  { key: 'PARSED', label: '📋 Needs contractor' },
  { key: 'ASSIGNED', label: '🔧 Assigned' },
  { key: 'IN_PROGRESS', label: '🚧 In progress' },
  { key: 'PHOTOS_UPLOADED', label: '📸 Photos in — needs review' },
  { key: 'READY_FOR_SUBMISSION', label: '📤 Ready to submit' },
  { key: 'SUBMITTED', label: '🏛️ Submitted to city' },
];

export function buildAppHomeView(data: AppHomeData): View {
  const blocks: KnownBlock[] = [
    {
      type: 'header',
      text: { type: 'plain_text', text: 'Abatement snapshot' },
    },
    {
      type: 'context',
      elements: [
        { type: 'mrkdwn', text: 'Where every violation stands right now. Run `/noi` in any channel to add a new Notice of Infraction.' },
      ],
    },
    { type: 'divider' },
  ];

  const statusLines = STATUS_LABELS
    .filter((s) => (data.statusCounts[s.key] ?? 0) > 0)
    .map((s) => `${s.label}: *${data.statusCounts[s.key]}*`);
  blocks.push({
    type: 'section',
    text: {
      type: 'mrkdwn',
      text: statusLines.length > 0 ? statusLines.join('\n') : '_No active violations — all clear._ :tada:',
    },
  });

  if (data.upcomingDeadlines.length > 0) {
    blocks.push({ type: 'divider' });
    blocks.push({
      type: 'section',
      text: { type: 'mrkdwn', text: '*⏰ Next abatement deadlines*' },
    });
    for (const d of data.upcomingDeadlines) {
      blocks.push({
        type: 'section',
        text: {
          type: 'mrkdwn',
          text: `*${d.deadline}* — ${d.address ?? d.noticeId ?? 'unknown'} _(${d.status.toLowerCase().replace(/_/g, ' ')})_`,
        },
      });
    }
  }

  if (data.activeWorkOrders.length > 0) {
    blocks.push({ type: 'divider' });
    blocks.push({
      type: 'section',
      text: { type: 'mrkdwn', text: '*🔧 Open work orders*' },
    });
    for (const wo of data.activeWorkOrders) {
      blocks.push({
        type: 'section',
        text: {
          type: 'mrkdwn',
          text: `*${wo.contractorName}* — ${wo.address ?? 'address TBD'} · ${wo.status.toLowerCase().replace(/_/g, ' ')}${wo.dueDate ? ` · due ${wo.dueDate}` : ''}`,
        },
      });
    }
  }

  blocks.push({ type: 'divider' });
  blocks.push({
    type: 'context',
    elements: [
      { type: 'mrkdwn', text: `<${data.dashboardUrl}|Open the full dashboard> for photo review, reports, and history.` },
    ],
  });

  return { type: 'home', blocks };
}

export function buildParseFailedBlocks(filename: string, reason: string): KnownBlock[] {
  return [
    {
      type: 'section',
      text: {
        type: 'mrkdwn',
        text: `:x: Parsing *${filename}* failed: ${reason}\nYou can retry here or upload it via the web dashboard.`,
      },
    },
  ];
}
