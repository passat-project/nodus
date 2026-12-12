import { describe, expect, it } from 'vitest';

import {
  baseFacts,
  buildEngine,
  STAGE_ACTIVE,
  STAGE_DONE,
  stage,
  TR_SUBMIT,
  TX,
  USER,
} from './workflow-engine-fixes.fixture.js';

describe('WorkflowEngine (#1440): оптимизация повторного чтения subject', () => {
  it('execute с time.mode === if_empty не вызывает лишний adapter.subject', async () => {
    const workflow = {
      id: 'wf-1440',
      stages: [stage(STAGE_ACTIVE, 'В работе', 'active'), stage(STAGE_DONE, 'Завершена', 'closed')],
      transitions: [
        {
          id: TR_SUBMIT,
          name: 'Завершить',
          fromStageId: STAGE_ACTIVE,
          toStageId: STAGE_DONE,
          display: 'primary' as const,
          intent: 'action' as const,
          sortOrder: 0,
          form: { enabled: true, sections: [{ kind: 'time', mode: 'if_empty' }] },
          rules: { conditions: [], validators: [], steps: [] },
        },
      ],
      actions: [],
    };
    const { engine, adapter } = buildEngine(workflow, {
      facts: { ...baseFacts, spentMinutes: 15 },
    });

    await engine.execute(
      TX as never,
      't-1',
      'task',
      USER,
      { transitionId: TR_SUBMIT },
      { form: { time: { minutes: 30, date: '2026-12-12' } } },
    );

    expect(adapter.applyForm).not.toHaveBeenCalled();
    expect(adapter.subject).toHaveBeenCalledTimes(1);
  });
});
