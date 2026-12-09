import { describe, expect, it, vi } from 'vitest';

import { WorkflowRulesQueue, type RuleJobData } from './workflow-rules.queue.js';

const JOB: RuleJobData = {
  workflowId: '00000000-0000-4000-8000-000000000001',
  ruleIds: ['00000000-0000-4000-8000-000000000002'],
  recordKind: 'task',
  recordId: '00000000-0000-4000-8000-000000000003',
  eventId: '00000000-0000-4000-8000-000000000004',
};

describe('WorkflowRulesQueue.enqueue (#1108)', () => {
  it('недоступный Redis помечает ошибку retryForever — outbox не снимет задание', async () => {
    const queue = new WorkflowRulesQueue({ setContext: vi.fn(), warn: vi.fn() } as never);
    const addBulk = vi.fn().mockRejectedValue(new Error('redis down'));
    (queue as unknown as { queue: unknown }).queue = { addBulk };

    await expect(queue.enqueue([JOB])).rejects.toMatchObject({ retryForever: true });
    expect(addBulk).toHaveBeenCalledTimes(1);
  });
});
