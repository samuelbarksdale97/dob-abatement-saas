import { inngest } from '../client';
import { createAdminClient } from '@/lib/supabase/server';
import { getSlackClient } from '@/lib/slack/client';
import { buildProgressBlocks } from '@/lib/slack/blocks';

/**
 * Posts contractor progress into Slack. Channel comes from
 * SLACK_DEFAULT_CHANNEL (one ops channel for the whole org — single-workspace
 * internal app). If unset, these functions no-op so the contractor portal is
 * never blocked by Slack config.
 */

function progressChannel(): string | null {
  return process.env.SLACK_DEFAULT_CHANNEL ?? null;
}

function dashboardUrl(violationId: string): string {
  return `${process.env.NEXT_PUBLIC_APP_URL ?? 'https://yoke.nexark.ai'}/dashboard/${violationId}`;
}

/** Work-order status changes (contractor tapped "start" / "complete"). */
export const slackNotifyWorkOrderStatus = inngest.createFunction(
  { id: 'slack-notify-work-order-status', retries: 1 },
  { event: 'contractor/status.updated' },
  async ({ event, step }) => {
    const channel = progressChannel();
    if (!channel) return { skipped: 'SLACK_DEFAULT_CHANNEL not set' };

    const { workOrderId, violationId, status } = event.data;

    await step.run('post-status-update', async () => {
      const supabase = createAdminClient();
      const { data: wo } = await supabase
        .from('work_orders')
        .select('contractor_name, violations(notice_id, infraction_address)')
        .eq('id', workOrderId)
        .single();

      const violation = Array.isArray(wo?.violations) ? wo?.violations[0] : wo?.violations;
      const label = violation?.infraction_address ?? violation?.notice_id ?? 'a violation';
      const detail =
        status === 'COMPLETED'
          ? 'marked all repairs *complete* :white_check_mark: — photos are ready for review.'
          : 'started work on the repairs.';

      await getSlackClient().chat.postMessage({
        channel,
        text: `${wo?.contractor_name ?? 'Contractor'} — ${label}: ${status}`,
        blocks: buildProgressBlocks({
          kind: 'status',
          contractorName: wo?.contractor_name ?? 'Contractor',
          violationLabel: label,
          detail,
          dashboardUrl: dashboardUrl(violationId),
        }),
      });
    });

    return { posted: true };
  },
);

/**
 * Repair-photo uploads, debounced per violation so a 12-photo upload burst
 * becomes one Slack message instead of twelve.
 */
export const slackNotifyContractorPhotos = inngest.createFunction(
  {
    id: 'slack-notify-contractor-photos',
    retries: 1,
    debounce: { key: 'event.data.violationId', period: '2m' },
  },
  { event: 'contractor/photos.uploaded' },
  async ({ event, step }) => {
    const channel = progressChannel();
    if (!channel) return { skipped: 'SLACK_DEFAULT_CHANNEL not set' };

    const { violationId, contractorName } = event.data;

    await step.run('post-photo-update', async () => {
      const supabase = createAdminClient();
      const [{ data: violation }, { data: items }, { data: afterPhotos }] = await Promise.all([
        supabase
          .from('violations')
          .select('notice_id, infraction_address')
          .eq('id', violationId)
          .single(),
        supabase
          .from('violation_items')
          .select('id')
          .eq('violation_id', violationId),
        supabase
          .from('photos')
          .select('violation_item_id')
          .eq('violation_id', violationId)
          .eq('photo_type', 'AFTER'),
      ]);

      const label = violation?.infraction_address ?? violation?.notice_id ?? 'a violation';
      const itemsWithAfter = new Set((afterPhotos ?? []).map((p) => p.violation_item_id)).size;
      const totalItems = items?.length ?? 0;

      await getSlackClient().chat.postMessage({
        channel,
        text: `${contractorName ?? 'Contractor'} uploaded repair photos — ${label}`,
        blocks: buildProgressBlocks({
          kind: 'photos',
          contractorName: contractorName ?? 'Contractor',
          violationLabel: label,
          detail: `uploaded new repair photos — *${itemsWithAfter} of ${totalItems}* items now have AFTER photos.`,
          dashboardUrl: dashboardUrl(violationId),
        }),
      });
    });

    return { posted: true };
  },
);
