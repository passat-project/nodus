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

function makeService(rows: RuleRunRow[], visible: readonly string[] = [RECORD]) {
  const repo = { runs: vi.fn(async () => rows) };
  const tasks = {
    refs: vi.fn(async () => [
      { id: RECORD, name: 'Хост-задача' },
      { id: FAILED, name: 'Согласовать узел В-12' },
    ]),
    visibleForMany: vi.fn(async () => new Set(visible)),
  };
  const letters = {
    refs: vi.fn(async () => []),
    visibleForMany: vi.fn(async () => new Set<string>()),
  };
  const service = new WorkflowRulesService(
    repo as never,
    { findMeta: vi.fn(async () => ({ kind: 'task', ownerId: null })) } as never,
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
      [RECORD, FAILED],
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

  it('журнал маршрута проекта: невидимые секретные проекты и их папки полностью скрыты (#856)', async () => {
    const PROJ_OPEN = '00000000-0000-4000-8000-000000000101';
    const PROJ_SECRET = '00000000-0000-4000-8000-000000000102';
    const NODE_SECRET = '00000000-0000-4000-8000-000000000103';
    const repo = {
      runs: vi.fn(async () => [
        {
          ...row(null),
          id: 'run-open',
          recordKind: 'project',
          recordId: PROJ_OPEN,
          status: 'done',
        },
        {
          ...row(null),
          id: 'run-secret',
          recordKind: 'project',
          recordId: PROJ_SECRET,
          status: 'skipped',
        },
        { ...row(null), id: 'run-node', recordKind: 'node', recordId: NODE_SECRET, status: 'done' },
      ]),
    };
    const projects = {
      refsFor: vi.fn(async () => [{ id: PROJ_OPEN, name: 'Открытый' }]),
      numberContext: vi.fn(async () => ({
        projects: [],
        nodes: [{ id: NODE_SECRET, projectId: PROJ_SECRET, name: 'Секретная папка' }],
      })),
    };
    const service = new WorkflowRulesService(
      repo as never,
      { findMeta: vi.fn(async () => ({ kind: 'project', ownerId: null })) } as never,
      { run: async (fn: (tx: unknown) => Promise<unknown>) => fn({}) } as never,
      { refs: vi.fn(async () => []), visibleForMany: vi.fn(async () => new Set()) } as never,
      { refs: vi.fn(async () => []), visibleForMany: vi.fn(async () => new Set()) } as never,
      projects as never,
    );
    const runs = await service.runs(
      { id: 'u-setup', permissions: [Permission.PROJECT_SETUP_MANAGE] },
      WF,
      'r1',
      { limit: 50 },
    );
    expect(runs.map((r) => r.id)).toEqual(['run-open']);
    expect(runs[0]?.recordName).toBe('Открытый');
  });

  it('журнал папки: имя открытой папки берётся из проектного порта (#1108)', async () => {
    const PROJECT = '00000000-0000-4000-8000-000000000104';
    const NODE = '00000000-0000-4000-8000-000000000105';
    const repo = {
      runs: vi.fn(async () => [
        { ...row(null), id: 'run-node', recordKind: 'node', recordId: NODE, status: 'done' },
      ]),
    };
    const projects = {
      refsFor: vi.fn(async () => [{ id: PROJECT, name: 'Открытый проект' }]),
      numberContext: vi.fn(async () => ({
        projects: [],
        nodes: [{ id: NODE, projectId: PROJECT, name: 'Папка А' }],
      })),
    };
    const service = new WorkflowRulesService(
      repo as never,
      { findMeta: vi.fn(async () => ({ kind: 'project', ownerId: null })) } as never,
      { run: async (fn: (tx: unknown) => Promise<unknown>) => fn({}) } as never,
      { refs: vi.fn(async () => []), visibleForMany: vi.fn(async () => new Set()) } as never,
      { refs: vi.fn(async () => []), visibleForMany: vi.fn(async () => new Set()) } as never,
      projects as never,
    );

    const runs = await service.runs(
      { id: 'u-setup', permissions: [Permission.PROJECT_SETUP_MANAGE] },
      WF,
      'r1',
      { limit: 50 },
    );

    expect(runs[0]?.recordName).toBe('Папка А');
  });

  it('журнал скрывает строки с невидимым хостом task или registry_row', async () => {
    const made = makeService([row({ kind: 'chain' })], []);
    expect(await made.service.runs(USER, WF, 'r1', { limit: 50 })).toEqual([]);
  });

  it('states маршрута проекта скрыты без project.view_secret и workflow.manage (#856)', async () => {
    const statesOf = vi.fn(async () => [{ ruleId: 'r1', failures: 3, disabledAt: null }]);
    const service = new WorkflowRulesService(
      { statesOf } as never,
      { findMeta: vi.fn(async () => ({ kind: 'project', ownerId: null })) } as never,
      { run: async (fn: (tx: unknown) => Promise<unknown>) => fn({}) } as never,
      { refs: vi.fn(async () => []), visibleForMany: vi.fn(async () => new Set()) } as never,
      { refs: vi.fn(async () => []), visibleForMany: vi.fn(async () => new Set()) } as never,
    );
    expect(
      await service.states({ id: 'u1', permissions: [Permission.PROJECT_SETUP_MANAGE] }, WF),
    ).toEqual([]);
    expect(statesOf).not.toHaveBeenCalled();

    expect(
      await service.states(
        {
          id: 'u2',
          permissions: [Permission.PROJECT_SETUP_MANAGE, Permission.PROJECT_VIEW_SECRET],
        },
        WF,
      ),
    ).toHaveLength(1);
  });

  it('W13-1: enable чужого/системного правила проекта запрещён без workflow.manage (403)', async () => {
    const resetState = vi.fn(async () => void 0);
    const repo = {
      publishedRules: vi.fn(async () => [
        {
          id: 'r-sys',
          name: 'Системное',
          ownerId: null,
          enabled: true,
          onAutomation: false,
          event: { kind: 'stage_reached', stageId: 's1' },
          conditions: [],
          steps: [],
        },
      ]),
      resetState,
      stateOf: vi.fn(async () => null),
    };
    const service = new WorkflowRulesService(
      repo as never,
      { findMeta: vi.fn(async () => ({ kind: 'project', ownerId: null })) } as never,
      { run: async (fn: (tx: unknown) => Promise<unknown>) => fn({}) } as never,
      { refs: vi.fn(async () => []), visibleForMany: vi.fn(async () => new Set()) } as never,
      { refs: vi.fn(async () => []), visibleForMany: vi.fn(async () => new Set()) } as never,
    );
    await expect(
      service.enable({ id: 'u1', permissions: [Permission.PROJECT_SETUP_MANAGE] }, WF, 'r-sys'),
    ).rejects.toThrow();
    expect(resetState).not.toHaveBeenCalled();
  });

  it('экземплярный маршрут проекта (ownerId != null) недоступен журналу правил (404)', async () => {
    const service = new WorkflowRulesService(
      { statesOf: vi.fn(async () => []) } as never,
      { findMeta: vi.fn(async () => ({ kind: 'project', ownerId: 'proj-secret' })) } as never,
      { run: async (fn: (tx: unknown) => Promise<unknown>) => fn({}) } as never,
      { refs: vi.fn(async () => []), visibleForMany: vi.fn(async () => new Set()) } as never,
      { refs: vi.fn(async () => []), visibleForMany: vi.fn(async () => new Set()) } as never,
    );
    await expect(
      service.states({ id: 'u1', permissions: [Permission.PROJECT_SETUP_MANAGE] }, WF),
    ).rejects.toThrow('Workflow not found');
  });
});
