import { describe, expect, it, vi } from 'vitest';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { catalogUuid } from './catalog-ids.js';
import { createCatalogRefs } from './catalog-refs.js';
import type { CatalogRepository } from './catalog.repository.js';
import { seedActions, seedRules, seedTemplates, type CatalogSeedContext } from './catalog-seed.js';
import {
  CATALOG_PROCESS_TYPES,
  type CatalogAction,
  type CatalogRule,
  type CatalogTemplate,
} from './system-catalog.js';

/** Чистая БД-мока засева содержимого каталога (#463): строк нет, всё
 *  создаётся; ссылки по кодам — свой маршрут письма. */
const STAGE = '00000000-0000-4000-8000-000000000001';
const BUTTON = '00000000-0000-4000-8000-000000000002';
const TEMPLATE = '00000000-0000-4000-8000-000000000003';

function setup(
  state: {
    actions?: { id: string; code: string | null }[];
    foundAction?: { id: string } | null;
  } = {},
) {
  const repo = {
    liveActions: vi.fn().mockResolvedValue(state.actions ?? []),
    findAction: vi.fn().mockResolvedValue(state.foundAction ?? null),
    createAction: vi.fn(),
    updateAction: vi.fn(),
    archiveAction: vi.fn(),
    saveRules: vi.fn(),
    upsertTemplate: vi.fn(),
  };
  const refs = createCatalogRefs({
    workflowCode: 'letter.incoming',
    stages: new Map([['on_resolution', STAGE]]),
    transitions: new Map([['register', BUTTON]]),
    templates: new Map([['task/instruction', TEMPLATE]]),
    types: new Map([['task', 'type-task']]),
    foreignTransition: async () => null,
  });
  const ctx: CatalogSeedContext = {
    tx: {} as TransactionClient,
    repo: repo as unknown as CatalogRepository,
    workflowId: 'wf-incoming',
    workflowCode: 'letter.incoming',
    stages: new Map([['on_resolution', STAGE]]),
    refs,
  };
  return { repo, ctx };
}

const ACTION: CatalogAction = {
  code: 'transfer',
  name: 'Передать другому руководителю',
  stage: 'on_resolution',
  display: 'button',
  rules: { conditions: [{ kind: 'role_in', roles: ['addressee'] }] },
  steps: [
    {
      kind: 'transition',
      target: { subject: { kind: 'self' }, where: [] },
      to: { kind: 'button', typeId: '', transitionId: '@transition:register' },
    },
  ],
};

describe('засев действий каталога (#633)', () => {
  it('чистая БД: действие создаётся со стадией по коду и подменённой кнопкой шага', async () => {
    const { repo, ctx } = setup();
    await seedActions(ctx, [ACTION]);

    expect(repo.createAction).toHaveBeenCalledTimes(1);
    const [tx, workflowId, code, data] = repo.createAction.mock.calls[0]!;
    expect(tx).toBe(ctx.tx);
    expect(workflowId).toBe('wf-incoming');
    expect(code).toBe('transfer');
    expect(data).toMatchObject({
      name: 'Передать другому руководителю',
      stageId: STAGE,
      display: 'button',
      sortOrder: 0,
      rules: { conditions: [{ kind: 'role_in', roles: ['addressee'] }] },
      form: { enabled: false, sections: [] },
    });
    expect(data.rules.steps[0]).toMatchObject({
      kind: 'transition',
      to: { kind: 'button', transitionId: BUTTON },
    });
  });

  it('«в любом статусе» — stageId null; неизвестная стадия — ошибка засева', async () => {
    const { repo, ctx } = setup();
    await seedActions(ctx, [{ ...ACTION, stage: null }]);
    expect(repo.createAction.mock.calls[0]![3]).toMatchObject({ stageId: null });

    const broken = setup();
    await expect(seedActions(broken.ctx, [{ ...ACTION, stage: 'missing' }])).rejects.toThrow(
      /стадия «missing» не найдена/,
    );
  });

  it('повторный засев той же ревизии: то же содержимое уходит в обновление, без изменений', async () => {
    const first = setup();
    await seedActions(first.ctx, [ACTION]);
    const created = first.repo.createAction.mock.calls[0]![3];

    const again = setup({ foundAction: { id: 'action-1' } });
    await seedActions(again.ctx, [ACTION]);
    expect(again.repo.createAction).not.toHaveBeenCalled();
    expect(again.repo.updateAction).toHaveBeenCalledWith(again.ctx.tx, 'action-1', created);
  });

  it('действия вне каталога архивируются, действия без кода не трогаются', async () => {
    const { repo, ctx } = setup({
      actions: [
        { id: 'action-legacy', code: 'legacy' },
        { id: 'action-editor', code: null },
      ],
    });
    const archived = await seedActions(ctx, [ACTION]);

    expect(archived).toEqual(['legacy']);
    expect(repo.archiveAction).toHaveBeenCalledTimes(1);
    expect(repo.archiveAction).toHaveBeenCalledWith(ctx.tx, 'action-legacy', expect.any(Date));
  });
});

const RULE: CatalogRule = {
  code: 'resolved',
  name: 'Письмо расписано',
  event: { kind: 'stage_reached', stageId: '@stage:on_resolution' },
  conditions: [
    {
      kind: 'records',
      query: {
        subject: { kind: 'self' },
        quantifier: 'any',
        where: [{ kind: 'stage_is', stageId: '@stage:on_resolution' }],
      },
    },
  ],
  steps: [
    {
      kind: 'create_tasks',
      id: 'make',
      templateId: '@template:task/instruction',
      place: { kind: 'same_folder' },
      mode: { kind: 'single' },
    },
  ],
};

describe('засев правил каталога (#448)', () => {
  it('правило пишется в раздел документа: id стабилен, владельца нет, коды подменены', async () => {
    const { repo, ctx } = setup();
    await seedRules(ctx, [RULE]);

    expect(repo.saveRules).toHaveBeenCalledTimes(1);
    const [tx, workflowId, rules] = repo.saveRules.mock.calls[0]!;
    expect(tx).toBe(ctx.tx);
    expect(workflowId).toBe('wf-incoming');
    expect(rules).toEqual([
      {
        id: catalogUuid('letter.incoming', 'rule', 'resolved'),
        name: 'Письмо расписано',
        ownerId: null,
        enabled: true,
        onAutomation: false,
        event: { kind: 'stage_reached', stageId: STAGE },
        conditions: [
          {
            kind: 'records',
            query: {
              subject: { kind: 'self' },
              quantifier: 'any',
              where: [{ kind: 'stage_is', stageId: STAGE }],
            },
          },
        ],
        steps: [
          {
            kind: 'create_tasks',
            id: 'make',
            condition: null,
            templateId: TEMPLATE,
            place: { kind: 'same_folder' },
            mode: { kind: 'single' },
            untilClosed: true,
          },
        ],
      },
    ]);
  });

  it('повторный засев даёт тот же id (идемпотентно), пустой каталог правил — пустой раздел', async () => {
    const first = setup();
    await seedRules(first.ctx, [RULE]);
    const second = setup();
    await seedRules(second.ctx, [RULE]);
    expect(second.repo.saveRules.mock.calls[0]![2]).toEqual(first.repo.saveRules.mock.calls[0]![2]);

    const empty = setup();
    await seedRules(empty.ctx, []);
    expect(empty.repo.saveRules).toHaveBeenCalledWith(empty.ctx.tx, 'wf-incoming', []);
  });

  it('неизвестный код в правиле — ошибка засева, строка в БД не пишется', async () => {
    const { repo, ctx } = setup();
    await expect(
      seedRules(ctx, [{ ...RULE, event: { kind: 'stage_reached', stageId: '@stage:missing' } }]),
    ).rejects.toThrow(/@stage:missing/);
    expect(repo.saveRules).not.toHaveBeenCalled();
  });
});

describe('засев шаблонов задач типа (#436)', () => {
  const TEMPLATE_DEF: CatalogTemplate = {
    code: 'instruction',
    name: 'Поручение',
    title: { kind: 'literal', value: 'Поручение' },
  };

  it('создание по стабильному id от кодов типа и шаблона; повтор — тот же id и тело', async () => {
    const { repo, ctx } = setup();
    const def = { typeId: 'type-task', typeCode: 'task', templates: [TEMPLATE_DEF] };

    await seedTemplates(ctx.tx, ctx.repo, def);
    await seedTemplates(ctx.tx, ctx.repo, def);

    const expectedId = catalogUuid('task', 'template', 'instruction');
    expect(repo.upsertTemplate).toHaveBeenCalledTimes(2);
    const first = repo.upsertTemplate.mock.calls[0]![1];
    expect(first).toEqual({
      id: expectedId,
      typeId: 'type-task',
      sortOrder: 0,
      body: {
        name: 'Поручение',
        title: { kind: 'literal', value: 'Поручение' },
        fields: [],
        assignee: null,
        deadline: null,
      },
    });
    expect(repo.upsertTemplate.mock.calls[1]![1]).toEqual(first);
  });
});

describe('системный каталог задач: переходы возврата из архива (#377)', () => {
  it('в стандартном и быстром маршрутах «Возобновить» (return_done) и «Восстановить» (reopen) — служебные', () => {
    for (const code of ['task.default', 'task.quick'] as const) {
      const entry = CATALOG_PROCESS_TYPES.find((item) => item.workflow.code === code);
      expect(entry).toBeDefined();
      const returnDone = entry!.workflow.transitions.find((t) => t.code === 'return_done');
      const reopen = entry!.workflow.transitions.find((t) => t.code === 'reopen');
      expect(returnDone?.intent).toBe('service');
      expect(reopen?.intent).toBe('service');
    }
  });
});
