import { inngest } from '../client';
import { createAdminClient } from '@/lib/supabase/server';
import { getSlackClient } from '@/lib/slack/client';
import { buildProgressBlocks, buildContractorPhotosBlocks } from '@/lib/slack/blocks';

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
      const label = violationLabel(violation);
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
          // Repairs done → next human step is the submission report
          offerReportForViolationId: status === 'COMPLETED' ? violationId : undefined,
        }),
      });
    });

    return { posted: true };
  },
);

function violationLabel(
  violation: { notice_id?: string | null; infraction_address?: string | null } | null | undefined,
): string {
  if (violation?.infraction_address && violation?.notice_id) {
    return `${violation.infraction_address} (${violation.notice_id})`;
  }
  return violation?.infraction_address ?? violation?.notice_id ?? 'a violation';
}

// How far back to collect "recent" uploads for one debounced message. Wide
// enough to cover the debounce window plus slow multi-photo sessions.
const RECENT_UPLOAD_WINDOW_MS = 10 * 60 * 1000;

/**
 * Repair-photo uploads. Debounced 30s per violation: near-real-time, but a
 * burst of uploads still lands as ONE message — with the actual photos
 * inline so the team sees the work, not just a count.
 */
export const slackNotifyContractorPhotos = inngest.createFunction(
  {
    id: 'slack-notify-contractor-photos',
    retries: 1,
    debounce: { key: 'event.data.violationId', period: '30s' },
  },
  { event: 'contractor/photos.uploaded' },
  async ({ event, step }) => {
    const channel = progressChannel();
    if (!channel) return { skipped: 'SLACK_DEFAULT_CHANNEL not set' };

    const { violationId, contractorName } = event.data;

    await step.run('post-photo-update', async () => {
      const supabase = createAdminClient();
      const since = new Date(Date.now() - RECENT_UPLOAD_WINDOW_MS).toISOString();
      const [{ data: violation }, { data: items }, { data: contractorPhotos }] = await Promise.all([
        supabase
          .from('violations')
          .select('notice_id, infraction_address')
          .eq('id', violationId)
          .single(),
        supabase
          .from('violation_items')
          .select('id, item_number, violation_code')
          .eq('violation_id', violationId),
        supabase
          .from('photos')
          .select('violation_item_id, photo_type, storage_path, created_at')
          .eq('violation_id', violationId)
          .in('photo_type', ['BEFORE', 'AFTER'])
          .order('created_at', { ascending: false }),
      ]);

      const itemById = new Map((items ?? []).map((it) => [it.id, it]));
      const itemsWithAfter = new Set(
        (contractorPhotos ?? [])
          .filter((p) => p.photo_type === 'AFTER')
          .map((p) => p.violation_item_id),
      ).size;

      // Sign the photos from this upload burst (newest first)
      const recent = (contractorPhotos ?? []).filter((p) => p.created_at >= since);
      const signedPhotos: Array<{ url: string; title: string }> = [];
      for (const photo of recent.slice(0, 8)) {
        const { data: signed } = await supabase.storage
          .from('contractor-photos')
          .createSignedUrl(photo.storage_path, 60 * 60 * 24 * 7);
        if (!signed?.signedUrl) continue;
        const item = itemById.get(photo.violation_item_id);
        signedPhotos.push({
          url: signed.signedUrl,
          title: item
            ? `#${item.item_number} — ${item.violation_code} · ${photo.photo_type}`
            : photo.photo_type,
        });
      }

      await getSlackClient().chat.postMessage({
        channel,
        text: `${contractorName ?? 'Contractor'} uploaded repair photos — ${violationLabel(violation)}`,
        blocks: buildContractorPhotosBlocks({
          contractorName: contractorName ?? 'Contractor',
          violationLabel: violationLabel(violation),
          itemsWithAfter,
          totalItems: items?.length ?? 0,
          photos: signedPhotos,
          dashboardUrl: dashboardUrl(violationId),
        }),
      });
    });

    return { posted: true };
  },
);
