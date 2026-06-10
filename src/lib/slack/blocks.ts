import type { View, KnownBlock } from '@slack/web-api';
import { NOI_FILE_INPUT_ACTION_ID, NOI_UPLOAD_MODAL_CALLBACK_ID } from './payload';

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

  return blocks;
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
