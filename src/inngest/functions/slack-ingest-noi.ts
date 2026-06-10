import { inngest } from '../client';
import { createAdminClient } from '@/lib/supabase/server';
import { getSlackClient, downloadSlackFile } from '@/lib/slack/client';
import {
  buildParseStartedBlocks,
  buildParseResultBlocks,
  buildParseFailedBlocks,
  buildItemPhotoBlocks,
} from '@/lib/slack/blocks';
import type { SlackUploadedFile } from '@/lib/slack/payload';
import { groupInspectorPhotos } from '@/lib/slack/photo-groups';
import { renderPdfPages } from '@/lib/pdf/render-page-server';

const POLL_INTERVAL = '15s';
const MAX_POLLS = 40; // ~10 minutes

const TERMINAL_STATUSES = ['completed', 'failed', 'duplicate', 'duplicate_pending'];

/**
 * Bridge between a Slack file_input submission and the existing parse
 * pipeline. Downloads the PDF from Slack with the bot token, stores it in the
 * same noi-pdfs bucket the web upload uses, creates the violation row exactly
 * like /api/parse, fires the same noi/parse.requested event, then polls the
 * violation row and posts the parsed results back to the channel.
 *
 * parse-noi.ts is intentionally untouched — Slack is just another caller.
 */
export const slackIngestNOI = inngest.createFunction(
  { id: 'slack-ingest-noi', retries: 2 },
  { event: 'slack/noi.uploaded' },
  async ({ event, step }) => {
    const file = event.data.file as SlackUploadedFile;
    const channelId = event.data.channelId as string;
    const orgId = process.env.SLACK_ORG_ID;
    if (!orgId) throw new Error('SLACK_ORG_ID is not set — cannot attribute upload to an org');

    const slack = getSlackClient();

    // Download from Slack + upload to Supabase storage in one step so the
    // binary never has to round-trip through Inngest's step state.
    const pdfStoragePath = await step.run('ingest-pdf-from-slack', async () => {
      const bytes = await downloadSlackFile(file.url_private_download);
      const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, '_');
      const path = `uploads/${Date.now()}_${safeName}`;

      const supabase = createAdminClient();
      const { error } = await supabase.storage
        .from('noi-pdfs')
        .upload(path, bytes, { contentType: file.mimetype || 'application/pdf' });
      if (error) throw new Error(`Storage upload failed: ${error.message}`);
      return path;
    });

    // Mirror of the violation insert in /api/parse (same initial step list).
    const violationId = await step.run('create-violation', async () => {
      const supabase = createAdminClient();
      const { data: violation, error } = await supabase
        .from('violations')
        .insert({
          org_id: orgId,
          pdf_storage_path: pdfStoragePath,
          source: 'parser',
          status: 'NEW',
          parse_status: 'pending',
          parse_metadata: {
            steps: [
              { step: 'ai_parse', status: 'pending' },
              { step: 'insert_records', status: 'pending' },
              { step: 'analyze_pages', status: 'pending' },
              { step: 'match_photos', status: 'pending' },
              { step: 'complete', status: 'pending' },
            ],
          },
        })
        .select()
        .single();
      if (error || !violation) {
        throw new Error(`Failed to create violation: ${error?.message}`);
      }
      return violation.id as string;
    });

    await step.run('notify-parse-started', async () => {
      await slack.chat.postMessage({
        channel: channelId,
        text: `Parsing ${file.name}…`,
        blocks: buildParseStartedBlocks(file.name),
      });
    });

    await step.sendEvent('trigger-parse', {
      name: 'noi/parse.requested',
      data: { violationId, pdfStoragePath, orgId },
    });

    // Poll until the existing pipeline reaches a terminal parse_status.
    let finalStatus = 'timeout';
    for (let i = 0; i < MAX_POLLS; i++) {
      await step.sleep(`wait-${i}`, POLL_INTERVAL);
      const status = await step.run(`check-parse-status-${i}`, async () => {
        const supabase = createAdminClient();
        const { data } = await supabase
          .from('violations')
          .select('parse_status')
          .eq('id', violationId)
          .single();
        return (data?.parse_status as string) ?? 'unknown';
      });
      if (TERMINAL_STATUSES.includes(status)) {
        finalStatus = status;
        break;
      }
    }

    const resultTs = await step.run('post-parse-result', async (): Promise<string | null> => {
      const supabase = createAdminClient();
      const dashboardUrl = `${process.env.NEXT_PUBLIC_APP_URL ?? 'https://yoke.nexark.ai'}/dashboard/${violationId}`;

      if (finalStatus === 'completed') {
        const { data: violation } = await supabase
          .from('violations')
          .select('notice_id, respondent, infraction_address, total_fines, abatement_deadline')
          .eq('id', violationId)
          .single();
        const { data: items } = await supabase
          .from('violation_items')
          .select('item_number, violation_code, priority, task_description, specific_location, fine')
          .eq('violation_id', violationId)
          .order('item_number');
        const { count: photoCount } = await supabase
          .from('photos')
          .select('id', { count: 'exact', head: true })
          .eq('violation_id', violationId);

        const posted = await slack.chat.postMessage({
          channel: channelId,
          text: `NOI parsed: ${violation?.notice_id ?? file.name}`,
          blocks: buildParseResultBlocks(
            {
              noticeId: violation?.notice_id ?? null,
              respondent: violation?.respondent ?? null,
              infractionAddress: violation?.infraction_address ?? null,
              totalFines: violation?.total_fines ?? null,
              abatementDeadline: violation?.abatement_deadline ?? null,
            },
            (items ?? []).map((it) => ({
              itemNumber: it.item_number,
              violationCode: it.violation_code,
              priority: it.priority,
              taskDescription: it.task_description,
              specificLocation: it.specific_location,
              fine: it.fine,
            })),
            photoCount ?? 0,
            dashboardUrl,
            violationId,
          ),
        });
        return posted.ts ?? null;
      } else if (finalStatus === 'duplicate' || finalStatus === 'duplicate_pending') {
        await slack.chat.postMessage({
          channel: channelId,
          text: `Duplicate NOI: ${file.name}`,
          blocks: buildParseFailedBlocks(
            file.name,
            `this NOI looks like a duplicate of one already in the system (<${dashboardUrl}|review it here>)`,
          ),
        });
      } else {
        await slack.chat.postMessage({
          channel: channelId,
          text: `Parse failed: ${file.name}`,
          blocks: buildParseFailedBlocks(
            file.name,
            finalStatus === 'timeout'
              ? 'it did not finish within 10 minutes'
              : `parse pipeline reported \`${finalStatus}\``,
          ),
        });
      }
      return null;
    });

    // Thread the matched inspector photos under the results card — one reply
    // per violation item so each photo sits next to the violation it proves.
    // Inspector "photos" are PDF page references, not image files, so the
    // evidence pages are rendered to PNG server-side first (Slack image
    // blocks reject non-image URLs with invalid_blocks).
    if (finalStatus === 'completed' && resultTs) {
      await step.run('post-photo-threads', async () => {
        const supabase = createAdminClient();
        const { data: photos } = await supabase
          .from('photos')
          .select('matched_violation_code, violation_item_id, page_number')
          .eq('violation_id', violationId)
          .eq('photo_type', 'INSPECTOR')
          .order('page_number');
        if (!photos || photos.length === 0) return { posted: 0 };

        const { data: items } = await supabase
          .from('violation_items')
          .select('id, item_number, violation_code, specific_location, priority, fine, task_description')
          .eq('violation_id', violationId)
          .order('item_number');

        const groups = groupInspectorPhotos(photos, items ?? []);
        const allPages = [...new Set(groups.flatMap((g) => g.pageNumbers))];
        if (allPages.length === 0) return { posted: 0 };

        // Render the evidence pages from the NOI PDF to PNGs
        const { data: pdfBlob, error: downloadError } = await supabase.storage
          .from('noi-pdfs')
          .download(pdfStoragePath);
        if (!pdfBlob) {
          throw new Error(`PDF download for page render failed: ${downloadError?.message}`);
        }
        const rendered = await renderPdfPages(
          Buffer.from(await pdfBlob.arrayBuffer()),
          allPages,
          2.0,
        );

        // Store each PNG in the noi-renders bucket (noi-pdfs only allows
        // application/pdf) and sign a URL that outlives review (7 days).
        const urlByPage = new Map<number, string>();
        for (const page of rendered) {
          const renderPath = `${violationId}/page_${page.pageNumber}.png`;
          const { error: uploadError } = await supabase.storage
            .from('noi-renders')
            .upload(renderPath, page.buffer, { contentType: 'image/png', upsert: true });
          if (uploadError) continue;
          const { data: signed } = await supabase.storage
            .from('noi-renders')
            .createSignedUrl(renderPath, 60 * 60 * 24 * 7);
          if (signed?.signedUrl) urlByPage.set(page.pageNumber, signed.signedUrl);
        }

        let posted = 0;
        for (const group of groups) {
          const urls = group.pageNumbers
            .map((n) => urlByPage.get(n))
            .filter((u): u is string => Boolean(u));
          if (urls.length === 0) continue;

          await slack.chat.postMessage({
            channel: channelId,
            thread_ts: resultTs,
            text: `Inspector photos — ${group.label}`,
            blocks: buildItemPhotoBlocks({
              label: group.label,
              priority: group.priority,
              fine: group.fine,
              location: group.location,
              taskDescription: group.taskDescription,
              photos: urls.map((url, i) => ({
                url,
                altText: `Inspector photo ${i + 1} for ${group.label}`,
              })),
            }),
          });
          posted++;
        }
        return { posted, pagesRendered: rendered.length };
      });
    }

    return { violationId, finalStatus };
  },
);
