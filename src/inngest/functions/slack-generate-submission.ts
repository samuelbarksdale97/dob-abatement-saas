import { inngest } from '../client';
import { createAdminClient } from '@/lib/supabase/server';
import { getSlackClient } from '@/lib/slack/client';
import { buildSubmissionPdfDataServer } from '@/lib/pdf/prepare-submission-server';
import { generateSubmissionPdf } from '@/lib/pdf/generate-submission';
import { buildReportDeliveredBlocks } from '@/lib/slack/blocks';

/**
 * Generates the DOB submission report server-side (same jsPDF layout the web
 * app uses, fed by the server data preparer) and delivers the PDF straight
 * into the Slack channel via filesUploadV2 (files.getUploadURLExternal →
 * completeUploadExternal under the hood). A follow-up message carries the
 * "Mark as submitted" button — filing with the city stays a human act.
 */
export const slackGenerateSubmission = inngest.createFunction(
  { id: 'slack-generate-submission', retries: 1 },
  { event: 'slack/submission.generate' },
  async ({ event, step }) => {
    const { violationId, channelId, contact } = event.data;
    const slack = getSlackClient();

    let delivered: { pdfPath: string; pageCount: number; label: string } | null = null;
    try {
      // Generate + store + deliver in one step: the PDF buffer should not
      // round-trip through Inngest step state.
      delivered = await step.run('generate-and-deliver', async () => {
        const supabase = createAdminClient();
        const { data, noticeId } = await buildSubmissionPdfDataServer(supabase, violationId, contact);

        const blob = await generateSubmissionPdf(data);
        const pdfBuffer = Buffer.from(await blob.arrayBuffer());

        const pdfPath = `${violationId}/submission_${Date.now()}.pdf`;
        const { error: uploadError } = await supabase.storage
          .from('submissions')
          .upload(pdfPath, pdfBuffer, { contentType: 'application/pdf', upsert: true });
        if (uploadError) {
          // Slack delivery is the demo-critical path; storage is bookkeeping
          console.error('Submission PDF storage upload failed:', uploadError.message);
        }

        const filename = `Submission_${(noticeId ?? violationId).replace(/[^a-zA-Z0-9-]/g, '_')}.pdf`;
        await slack.filesUploadV2({
          channel_id: channelId,
          file: pdfBuffer,
          filename,
          title: `DOB Submission — ${noticeId ?? 'report'}`,
          initial_comment: `:page_facing_up: Submission report for *${data.address}* (NOI ${data.noiNumber}) — ${data.items.length + 1} pages.`,
        });

        return {
          pdfPath,
          pageCount: data.items.length + 1,
          label: data.address !== 'N/A' ? data.address : (noticeId ?? 'the violation'),
        };
      });
    } catch (error) {
      await step.run('post-generation-failure', async () => {
        await slack.chat.postMessage({
          channel: channelId,
          text: 'Submission report generation failed',
          blocks: [
            {
              type: 'section',
              text: {
                type: 'mrkdwn',
                text: `:x: Couldn't generate the submission report: ${error instanceof Error ? error.message : 'unknown error'}\nYou can still generate it from the web dashboard.`,
              },
            },
          ],
        });
      });
      throw error;
    }

    await step.run('post-mark-submitted-prompt', async () => {
      await slack.chat.postMessage({
        channel: channelId,
        text: 'Submission report ready — mark as submitted once filed',
        blocks: buildReportDeliveredBlocks({
          violationLabel: delivered!.label,
          pageCount: delivered!.pageCount,
          buttonValue: JSON.stringify({ violationId, pdfPath: delivered!.pdfPath }),
          dashboardUrl: `${process.env.NEXT_PUBLIC_APP_URL ?? 'https://yoke.nexark.ai'}/dashboard/${violationId}`,
        }),
      });
    });

    return { violationId, pdfPath: delivered!.pdfPath };
  },
);
