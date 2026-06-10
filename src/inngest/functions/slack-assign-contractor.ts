import { inngest } from '../client';
import { createAdminClient } from '@/lib/supabase/server';
import { createWorkOrderWithToken, WorkOrderError } from '@/lib/work-orders';
import { getSlackClient } from '@/lib/slack/client';
import { buildWorkOrderConfirmBlocks } from '@/lib/slack/blocks';

/**
 * Handles the assign-contractor modal submission: creates the work order +
 * contractor token + email through the same shared lib the web route uses,
 * then confirms in the channel. The contractor never touches Slack — they
 * get the existing /contractor/[token] web link.
 */
export const slackAssignContractor = inngest.createFunction(
  { id: 'slack-assign-contractor', retries: 1 },
  { event: 'slack/contractor.assign' },
  async ({ event, step }) => {
    const { violationId, channelId, contractorName, contractorEmail, contractorPhone, dueDate, notes } = event.data;
    const orgId = process.env.SLACK_ORG_ID;
    if (!orgId) throw new Error('SLACK_ORG_ID is not set');

    const slack = getSlackClient();

    const result = await step.run('create-work-order', async () => {
      try {
        const created = await createWorkOrderWithToken(createAdminClient(), {
          orgId,
          violationId,
          contractorName,
          contractorEmail,
          contractorPhone,
          dueDate,
          notes,
          createdBy: null, // Slack-surface assignment; no web session
        });
        return {
          ok: true as const,
          violationLabel:
            created.violation.infraction_address ?? created.violation.notice_id ?? 'the violation',
          emailError: created.emailError,
          magicLink: created.magicLink,
        };
      } catch (error) {
        if (error instanceof WorkOrderError) {
          return { ok: false as const, message: error.message };
        }
        throw error;
      }
    });

    await step.run('post-confirmation', async () => {
      const dashboardUrl = `${process.env.NEXT_PUBLIC_APP_URL ?? 'https://yoke.nexark.ai'}/dashboard/${violationId}`;
      if (result.ok) {
        await slack.chat.postMessage({
          channel: channelId,
          text: result.emailError
            ? `${contractorName} assigned — but the email failed to send`
            : `${contractorName} assigned — work-order link emailed`,
          blocks: buildWorkOrderConfirmBlocks({
            contractorName,
            contractorEmail,
            violationLabel: result.violationLabel,
            dueDate,
            dashboardUrl,
            emailError: result.emailError,
            magicLink: result.magicLink,
          }),
        });
      } else {
        await slack.chat.postMessage({
          channel: channelId,
          text: `Couldn't assign ${contractorName}`,
          blocks: [
            {
              type: 'section',
              text: {
                type: 'mrkdwn',
                text: `:x: Couldn't assign *${contractorName}*: ${result.message}\n<${dashboardUrl}|Open in dashboard> to sort it out.`,
              },
            },
          ],
        });
      }
    });

    return result;
  },
);
