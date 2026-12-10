import { describe, expect, it, vi } from 'vitest';
import { ErrorCode, Permission } from '@nodus/contracts';

import type { RuleRunRow } from './workflow-rules.repository.js';
import { WorkflowRulesService } from './workflow-rules.service.js';

/** Журнал правил (#448): состояния и ручное включение, имена записей отчёта
 *  шагов — только видимые смотрящему. */

const WF = '00000000-0000-4000-8000-0000000000f1';
const RECORD = '00000000-0000-4000-8000-0000000000a1';
const OTHER = '00000000-0000-4000-8000-0000000000a2';
const LETTER = '00000000-0000-4000-8000-0000000000b1';
const NODE = '00000000-0000-4000-8000-0000000000c1';
const EVENT = '00000000-0000-4000-8000-0000000000e1';
const USER = { id: 'u1', permissions: [Permission.WORKFLOW_MANAGE] as string[] };
const PROJECT_ADMIN = { id: 'u2', permissions: [Permission.PROJECT_SETUP_MANAGE] as string[] };

const row = (patch: Partial<RuleRunRow> = {}): RuleRunRow => ({
  id: 'run-1',
  workflowId: WF,
  ruleId: 'r1',
  recordKind: 'task',
  recordId: RECORD,
  eventId: EVENT,
  status: 'done',
  reason: null,
  report: [],
  createdAt: new Date('2026-11-20T10:00:00.000Z'),
  ...patch,
});

function makeService(
  rows: RuleRunRow[] = [],
  options: { visible?: readonly string[]; workflow?: unknown; state?: unknown } = {},
) {
  const repo = {
    runs: vi.fn(async () => rows),
    statesOf: vi.fn(async () => [
      { ruleId: 'r1', failures: 3, disabledAt: new Date('2026-11-20T10:00:00.000Z') },
      { ruleId: 'r2', failures: 0, disabledAt: null },
    ]),
    publishedRules: vi.fn(async () => [{ id: 'r1' }, { id: 'r2' }]),
    resetState: vi.fn(async () => undefined),
    stateOf: vi.fn(async () => options.state ?? null),
  };
  const workflows = {
    findMeta: vi.fn(async () =>
      options.workflow === undefined
        ? { kind: 'task', ownerId: null }
        : options.workflow
          ? { ownerId: null, ...options.workflow }
          : null,
    ),
  };
  const tasks = {
    refs: vi.fn(async (ids: readonly string[]) =>
      ids.map((id) => ({ id, name: id === RECORD ? 'Согласовать узел' : 'Созданная задача' })),
    ),
    visibleForMany: vi.fn(
      async (ids: readonly string[]) =>
        new Set(options.visible ?? ids.filter((id) => id === RECORD)),
    ),
  };
  const letters = {
    refs: vi.fn(async (ids: readonly string[]) => ids.map((id) => ({ id, name: 'Исходящее' }))),
    visibleForMany: vi.fn(async (ids: readonly string[]) => new Set(options.visible ?? ids)),
  };
  const service = new WorkflowRulesService(
    repo as never,
    workflows as never,
    { run: async (fn: (tx: unknown) => Promise<unknown>) => fn({}) } as never,
    tasks as never,
    letters as never,
  );
  return { service, repo, workflows, tasks, letters };
}

describe('WorkflowRulesService — состояния правил (#448)', () => {
  it('список состояний: сбои и время автоотключения', async () => {
    const { service } = makeService();

    await expect(service.states(USER, WF)).resolves.toEqual([
      { ruleId: 'r1', failures: 3, disabledAt: '2026-11-20T10:00:00.000Z' },
      { ruleId: 'r2', failures: 0, disabledAt: null },
    ]);
  });

  it('включение правила сбрасывает сбои и возвращает новое состояние', async () => {
    const { service, repo } = makeService([], {
      state: { ruleId: 'r1', failures: 0, disabledAt: null },
    });

    await expect(service.enable(USER, WF, 'r1')).resolves.toEqual({
      ruleId: 'r1',
      failures: 0,
      disabledAt: null,
    });
    expect(repo.resetState).toHaveBeenCalledWith(expect.anything(), WF, 'r1');
  });

  it('состояния ещё нет — включение отвечает «сбоев нет»', async () => {
    const { service } = makeService();

    await expect(service.enable(USER, WF, 'r2')).resolves.toEqual({
      ruleId: 'r2',
      failures: 0,
      disabledAt: null,
    });
  });

  it('правила нет в опубликованном документе — 404', async () => {
    const { service } = makeService();

    await expect(service.enable(USER, WF, 'нет-такого')).rejects.toMatchObject({
      code: ErrorCode.NOT_FOUND,
    });
  });

  it('маршрут проекта требует project.setup.manage, а не workflow.manage (#856)', async () => {
    const projectWf = makeService([], { workflow: { kind: 'project' } });
    await expect(projectWf.service.states(USER, WF)).rejects.toMatchObject({
      code: ErrorCode.FORBIDDEN,
    });
    // Без project.view_secret счётчики сбоев скрываются (защита от оракула секретных проектов).
    await expect(projectWf.service.states(PROJECT_ADMIN, WF)).resolves.toEqual([]);
    const projectAdminSecret = {
      ...PROJECT_ADMIN,
      permissions: [...PROJECT_ADMIN.permissions, Permission.PROJECT_VIEW_SECRET],
    };
    await expect(projectWf.service.states(projectAdminSecret, WF)).resolves.toHaveLength(2);
  });

  it('журнал личной доски и неизвестного маршрута — 404', async () => {
    const personal = makeService([], { workflow: { kind: 'board' } });
    await expect(personal.service.runs(USER, WF, 'r1', { limit: 10 })).rejects.toMatchObject({
      code: ErrorCode.NOT_FOUND,
    });

    const unknown = makeService([], { workflow: null });
    await expect(unknown.service.states(USER, WF)).rejects.toMatchObject({
      code: ErrorCode.NOT_FOUND,
    });
  });
});

describe('WorkflowRulesService — имена записей журнала (#448)', () => {
  it('отчёт шагов: отдаёт только видимые смотрящему записи, скрытые и недоступные исключаются', async () => {
    const { service, tasks } = makeService([
      row({
        report: [
          {
            step: '1',
            kind: 'notify',
            skipped: false,
            records: [
              { kind: 'task', id: RECORD },
              { kind: 'task', id: OTHER },
              { kind: 'node', id: NODE },
            ],
          },
        ],
      }),
    ]);

    const [run] = await service.runs(USER, WF, 'r1', { limit: 10 });

    expect(run?.recordName).toBe('Согласовать узел');
    // Невидимые записи отчёта (`OTHER`, недоступная папка `NODE`) полностью скрываются — без утечки UUID.
    expect(run?.report[0]?.records).toEqual([
      { kind: 'task', id: RECORD, name: 'Согласовать узел' },
    ]);
    // Имена собираются и по отчёту шагов, а не только по самой записи.
    expect(tasks.refs).toHaveBeenCalledWith([RECORD, OTHER]);
  });

  it('письмо в журнале: имя — из ссылок писем', async () => {
    const { service } = makeService([row({ recordKind: 'letter', recordId: LETTER })]);

    const [run] = await service.runs(USER, WF, 'r1', { limit: 10 });

    expect(run).toMatchObject({ recordKind: 'letter', recordName: 'Исходящее' });
  });

  it('запись отказа без вида — причина остаётся как есть', async () => {
    const reason = {
      kind: 'step',
      details: { step: '1', stepKind: 'notify', reason: 'blocked', record: { id: RECORD } },
    };
    const { service } = makeService([row({ status: 'failed', reason })]);

    const [run] = await service.runs(USER, WF, 'r1', { limit: 10 });

    expect(run?.reason).toEqual(reason);
  });

  it('отчёт не по схеме — пустой список, а не отказ журнала', async () => {
    const { service } = makeService([row({ report: [{ step: '1' }] })]);

    const [run] = await service.runs(USER, WF, 'r1', { limit: 10 });

    expect(run?.report).toEqual([]);
  });
});
