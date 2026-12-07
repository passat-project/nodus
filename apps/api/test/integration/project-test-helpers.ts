import { expect } from 'vitest';
import { projectDetailSchema, type ProjectDetail } from '@nodus/contracts';

import type { ChatTestFixture, ChatUser } from './chat-fixtures.js';

/** Доводит проект до итоговой (закрытой) стадии по маршруту («В проектирование» → «Сдать» → «Завершить», #856). */
export async function completeProjectViaTransitions<K extends string>(
  fx: ChatTestFixture<K>,
  actor: ChatUser,
  projectId: string,
): Promise<ProjectDetail> {
  for (let step = 0; step < 6; step += 1) {
    const detailRes = await fx.api(actor, 'GET', `/projects/${projectId}`);
    const detail = projectDetailSchema.parse(await detailRes.json());
    if (detail.stage.systemState === 'closed') return detail;
    const trRes = await fx.api(actor, 'GET', `/projects/${projectId}/transitions`);
    const transitions = (await trRes.json()) as {
      id: string;
      intent: string;
      toStageState: string;
      toStageOrder: number;
    }[];
    const next =
      transitions.find((t) => t.toStageState === 'closed') ??
      transitions.find((t) => t.intent === 'action' && t.toStageOrder > detail.stage.order) ??
      transitions[0];
    expect(next).toBeTruthy();
    const execRes = await fx.api(actor, 'POST', `/projects/${projectId}/transitions/${next!.id}`, {
      body: {},
    });
    expect(execRes.status, await execRes.clone().text()).toBe(200);
  }
  throw new Error('Failed to complete project via workflow transitions');
}
