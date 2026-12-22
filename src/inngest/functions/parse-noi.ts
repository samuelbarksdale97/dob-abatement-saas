import { inngest } from '../client';
import { markParseFailed, runNOIPipeline, type ParseJob } from '@/lib/noi-pipeline';

export const parseNOI = inngest.createFunction(
  {
    id: 'parse-noi-pdf',
    name: 'Parse NOI PDF',
    retries: 2,
    onFailure: async ({ event }) => {
      await markParseFailed(event.data.event.data as ParseJob);
    },
  },
  { event: 'noi/parse.requested' },
  async ({ event, step }) => runNOIPipeline(event.data as ParseJob, {
    // The shared steps return only JSON values or void.
    run: async <T>(id: string, task: () => Promise<T>) => (await step.run(id, task)) as T,
    waitForDecision: async () => {
      const decision = await step.waitForEvent('wait-for-duplicate-decision', {
        event: 'noi/duplicate.resolved',
        match: 'data.violationId',
        timeout: '5m',
      });
      return decision?.data.action === 'overwrite';
    },
  }),
);
