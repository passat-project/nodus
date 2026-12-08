import { describe, expect, it, vi } from 'vitest';
import { checkWorkflowDocument, type WorkflowDraftDocument } from '@nodus/contracts';
import type { PinoLogger } from 'nestjs-pino';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { parseForm } from '../workflow/transition-form.js';
import { parseRules } from '../workflow/transition-rules.js';
import { catalogUuid } from './catalog-ids.js';
import { createCatalogRefs, resolveCatalogRefs } from './catalog-refs.js';
import { seedCatalogProjectTypes, seedCatalogSavedViews } from './catalog-seed-project.js';
import { ASSIGNMENT_SEED_FIELD_IDS as F } from './system-catalog-assignments-ids.js';
import { CONTRACT_PROJECT_TYPES, CONTRACT_SAVED_VIEWS } from './system-catalog-contract.js';
import { ASSIGNMENT_CATALOG_PROCESS_TYPES } from './system-catalog-estimates.js';

/** Проверка валидности всех маршрутов #638 (0 ошибок и 0 предупреждений) и устойчивости посева к кастомизации. */
describe('Маршруты #638 и устойчивость каталога (ADR-0021)', () => {
  const TYPE_IDS = new Map<string, string>([
    ['kit', '99990000-0000-4000-8000-000000000001'],
    ['chg', '99990000-0000-4000-8000-000000000002'],
    ['adjacent_assignment', '99990000-0000-4000-8000-000000000003'],
    ['estimator_assignment', '99990000-0000-4000-8000-000000000004'],
    ['estimate', '99990000-0000-4000-8000-000000000005'],
  ]);
  const FIELD_NUMBERS = new Map<string, number>([
    [F.hasEstimates, 301],
    [F.version, 315],
    [F.rejectReason, 317],
  ]);

  it('маршруты «Задание смежнику», «Задание сметчикам» и «Смета» проходят checkWorkflowDocument без ошибок и предупреждений', async () => {
    for (const { workflow } of ASSIGNMENT_CATALOG_PROCESS_TYPES) {
      const stageIds = new Map(
        workflow.stages.map((s) => [s.code, catalogUuid(workflow.code, 'stage', s.code)]),
      );
      const refs = createCatalogRefs({
        workflowCode: workflow.code,
        stages: stageIds,
        transitions: new Map(),
        templates: new Map([['estimate/create', catalogUuid('estimate', 'template', 'create')]]),
        types: TYPE_IDS,
        fieldNumbers: FIELD_NUMBERS,
        foreignTransition: async () => null,
        dictItem: async (dict, code) => catalogUuid('dict_item', dict, code),
      });

      const doc: WorkflowDraftDocument = {
        stages: workflow.stages.map((s, idx) => ({
          id: stageIds.get(s.code)!,
          code: s.code,
          name: s.name,
          color: s.color,
          systemState: s.systemState,
          outcome: s.outcome ?? null,
          isInitial: s.isInitial ?? false,
          resultIssued: s.resultIssued ?? false,
          sortOrder: idx * 10,
          layoutX: idx * 240,
          layoutY: 0,
        })),
        transitions: await Promise.all(
          workflow.transitions.map(async (t, idx) => ({
            id: catalogUuid(workflow.code, 'transition', t.code),
            code: t.code,
            name: t.name,
            fromStageId: t.from ? stageIds.get(t.from)! : null,
            toStageId: stageIds.get(t.to)!,
            display: t.display,
            intent: t.intent ?? 'action',
            sortOrder: idx * 10,
            rules: parseRules({
              conditions: t.rules.conditions,
              validators: t.rules.validators ?? [],
              steps: t.steps ? await resolveCatalogRefs(t.steps, refs) : [],
            }),
            form: parseForm(t.form ?? { enabled: false, sections: [] }),
          })),
        ),
        actions: [],
      };
      const problems = checkWorkflowDocument(doc, { category: 'task' });
      expect(problems, `Проблемы в маршруте ${workflow.code}`).toEqual([]);
    }
  });

  it('seedCatalogProjectTypes и seedCatalogSavedViews не роняют старт при отсутствующей ссылке (ADR-0021)', async () => {
    const brokenRefs = createCatalogRefs({
      workflowCode: 'project.contract',
      stages: new Map(),
      transitions: new Map(),
      templates: new Map(),
      types: new Map(),
      fieldNumbers: FIELD_NUMBERS,
      foreignTransition: async () => null,
      foreignAction: async () => null,
      dictItem: async () => null,
    });
    const logger = { warn: vi.fn() } as unknown as PinoLogger;
    const ptSeeder = {
      liveProjectTypeIds: vi.fn(async () => []),
      seedCatalogProjectType: vi.fn(async () => true),
    };
    const svSeeder = { ensureTypeDefaultView: vi.fn(async () => true) };

    await seedCatalogProjectTypes(
      {} as TransactionClient,
      ptSeeder,
      CONTRACT_PROJECT_TYPES,
      brokenRefs,
      logger,
    );
    await seedCatalogSavedViews(
      {} as TransactionClient,
      svSeeder,
      CONTRACT_SAVED_VIEWS,
      brokenRefs,
      logger,
    );

    expect(ptSeeder.seedCatalogProjectType).not.toHaveBeenCalled();
    // «Сметы» (зависит от `@type:estimate`) пропущены с предупреждением, а «Пульс» (ссылки на статические виды папок) засеян.
    expect(svSeeder.ensureTypeDefaultView).toHaveBeenCalledTimes(1);
    expect(svSeeder.ensureTypeDefaultView).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ entity: 'folder', name: 'Пульс' }),
    );
    expect(logger.warn).toHaveBeenCalledTimes(2);
  });
});
