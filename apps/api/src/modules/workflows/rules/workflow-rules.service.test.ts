import { describe, expect, it, vi } from 'vitest';
import { Permission } from '@nodus/contracts';

import type { RuleRunRow } from './workflow-rules.repository.js';
import { WorkflowRulesService } from './workflow-rules.service.js';

/** Журнал правил (#448): причина «упал шаг» называет запись только видимую
 *  смотрящему — журнал не оракул доступа (видимость одна, #635). Запись
 *  отказа пере-резолвится тем же механизмом, что имена отчёта шагов. */

const WF = '00000000-0000-4000-8000-0000000000f1';
const RECORD = '00000000-0000-4000-8000-0000000000a1';
const FAILED = '00000000-0000-4000-8000-0000000000b1';
const EVENT = '00000000-0000-4000-8000-0000000000e1';

const USER = { id: 'u1', permissions: [Permission.WORKFLOW_MANAGE] as string[] };

const row = (reason: unknown): RuleRunRow => ({
  id: 'run-1',
  workflowId: WF,
  ruleId: 'r1',
  recordKind: 'task',
  recordId: RECORD,
  eventId: EVENT,
  status: 'failed',
  reason,
  report: [],
  createdAt: new Date('2026-11-16T10:00:00.000Z'),
});

/** Сбой шага: детали отказа кнопки (`stepFailureDetailsSchema`). */
const stepReason = (details: Record<string, unknown>) => ({
  kind: 'step',
  details: { step: '1', stepKind: 'transition', reason: 'blocked', ...details },
});

function makeService(rows: RuleRunRow[], visible: readonly string[] = []) {
  const repo = { runs: vi.fn(async () => rows) };
  const tasks = {
    refs: vi.fn(async () => [{ id: FAILED, name: 'Согласовать узел В-12' }]),
    visibleForMany: vi.fn(async () => new Set(visible)),
  };
  const letters = {
    refs: vi.fn(async () => []),
    visibleForMany: vi.fn(async () => new Set<string>()),
  };
  const service = new WorkflowRulesService(
    repo as never,
    { findMeta: vi.fn(async () => ({ kind: 'task' })) } as never,
    { run: async (fn: (tx: unknown) => Promise<unknown>) => fn({}) } as never,
    tasks as never,
    letters as never,
  );
  return { service, repo, tasks, letters };
}

describe('WorkflowRulesService — журнал запусков (#448)', () => {
  it('запись отказа шага видна смотрящему — имя пере-резолвится, текст причины цел', async () => {
    const made = makeService(
      [
        row(
          stepReason({
            record: { id: FAILED, entityKind: 'task', name: 'Старое имя' },
            hiddenRecord: false,
            detail: 'Не выполнены условия кнопки',
          }),
        ),
      ],
      [FAILED],
    );

    const [run] = await made.service.runs(USER, WF, 'r1', { limit: 50 });

    expect(run?.reason).toMatchObject({
      kind: 'step',
      details: {
        record: { id: FAILED, entityKind: 'task', name: 'Согласовать узел В-12' },
        hiddenRecord: false,
        detail: 'Не выполнены условия кнопки',
      },
    });
    // Видимость считается батчем по смотрящему, а не по актору правила.
    expect(made.tasks.visibleForMany).toHaveBeenCalledWith([RECORD, FAILED], USER);
  });

  it('запись отказа шага невидима смотрящему — записи нет, отметка «недоступна», текст убран', async () => {
    const made = makeService([
      row(
        stepReason({
          record: { id: FAILED, entityKind: 'task', name: 'Согласовать узел В-12' },
          hiddenRecord: false,
          detail: 'Не выполнены условия кнопки',
        }),
      ),
    ]);

    const [run] = await made.service.runs(USER, WF, 'r1', { limit: 50 });

    const details = (run?.reason as { details: Record<string, unknown> }).details;
    expect(details['record']).toBeNull();
    expect(details['hiddenRecord']).toBe(true);
    expect(details).not.toHaveProperty('detail');
  });

  it('причина без записи отказа (условие, автоматика, цепочка) не меняется', async () => {
    const made = makeService([row({ kind: 'chain' })]);

    const [run] = await made.service.runs(USER, WF, 'r1', { limit: 50 });

    expect(run?.reason).toEqual({ kind: 'chain' });
    expect(made.tasks.visibleForMany).toHaveBeenCalledWith([RECORD], USER);
  });
});
