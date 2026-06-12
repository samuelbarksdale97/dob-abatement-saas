import { serve } from 'inngest/next';

// Long-running Inngest steps execute inside this route's invocations — the
// submission-PDF step (render pages + photo conversion + jsPDF) can run
// 30-60s. Raise the ceiling; Vercel clamps to the plan max.
export const maxDuration = 300;
import { inngest } from '@/inngest/client';
import { parseNOI } from '@/inngest/functions/parse-noi';
import { emailSyncCron } from '@/inngest/functions/email-sync';
// import { deadlineCheck } from '@/inngest/functions/deadline-check'; // Disabled during backfill period — re-enable when caught up on old abatements
import { sendNotificationEmail } from '@/inngest/functions/send-notification-email';
import { slackIngestNOI } from '@/inngest/functions/slack-ingest-noi';
import { slackAssignContractor } from '@/inngest/functions/slack-assign-contractor';
import {
  slackNotifyWorkOrderStatus,
  slackNotifyContractorPhotos,
} from '@/inngest/functions/slack-notify-progress';
import { slackGenerateSubmission } from '@/inngest/functions/slack-generate-submission';

export const { GET, POST, PUT } = serve({
  client: inngest,
  functions: [
    parseNOI,
    emailSyncCron,
    sendNotificationEmail,
    slackIngestNOI,
    slackAssignContractor,
    slackNotifyWorkOrderStatus,
    slackNotifyContractorPhotos,
    slackGenerateSubmission,
  ], // deadlineCheck removed temporarily
});
