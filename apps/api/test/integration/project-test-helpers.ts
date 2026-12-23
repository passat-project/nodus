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

/** Проверяет, что внешний сотрудник не попал в состав закрытого проекта и видит задачу с замком (#1794). */
export async function expectExternalTaskOnly<K extends string>(
  fx: ChatTestFixture<K>,
  secretId: string,
  user: ChatUser,
  taskId: string,
): Promise<void> {
  const members = await fx.prisma.projectParticipant.findMany({
    where: { projectId: secretId },
    select: { userId: true },
  });
  expect(members.map((m) => m.userId)).not.toContain(user.id);
  const res = await fx.api(user, 'GET', `/tasks/${taskId}`);
  expect(res.status).toBe(200);
  const detail = (await res.json()) as {
    project: { id: string; code: string | null; accessible?: boolean } | null;
  };
  expect(detail.project).toMatchObject({ id: secretId, code: null, accessible: false });
}
