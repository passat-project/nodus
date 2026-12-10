import {
  listFilterSchema,
  projectFolderTreeSchema,
  projectSchemeDocumentSchema,
  WORKFLOW_EVENTS,
} from '@nodus/contracts';
import type { PinoLogger } from 'nestjs-pino';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type { EventBus } from '../../../core/events/event-bus.js';
import type { ProjectTypeCatalogSeeder } from '../../projects/ports/project-type-catalog-seeder.port.js';
import type { SavedViewCatalogSeeder } from '../../views/ports/saved-view-catalog-seeder.port.js';
import { parseForm } from '../workflow/transition-form.js';
import { parseRules } from '../workflow/transition-rules.js';
import type {
  CatalogProjectTypeDef,
  CatalogProjectWorkflowPatch,
  CatalogSavedViewDef,
} from './catalog-content.js';
import { CatalogPlaceholderError, resolveCatalogRefs, type CatalogRefs } from './catalog-refs.js';
import { seedActions } from './catalog-seed.js';
import type { CatalogRepository } from './catalog.repository.js';

export {
  buildRuntimeCatalogRefs,
  buildTypeConfigPatch,
  computeExcludedProjectTypeIds,
  ensureCatalogProcessTypes,
} from './catalog-seed-refs.js';

/**
 * Хелперы «засева один раз» (ADR-0021, #638) системных сохранённых списков,
 * патчей маршрутов проектов и конфигурации типов проектов (дерево папок, роли,
 * схема работ, форма и закреплённые вкладки).
 */

/** Исполняет шаг посева каталога, пропуская отсутствующие плейсхолдеры после ручной настройки (ADR-0021). */
async function skipUnresolved(
  logger: PinoLogger | undefined,
  meta: Record<string, string>,
  message: string,
  fn: () => Promise<void>,
): Promise<void> {
  try {
    await fn();
  } catch (err) {
    if (err instanceof CatalogPlaceholderError) {
      logger?.warn({ ...meta, err: err.message }, message);
      return;
    }
    throw err;
  }
}

/** Идемпотентный посев системных сохранённых списков (`saved_views`) через порт `views`. */
export async function seedCatalogSavedViews(
  tx: TransactionClient,
  seeder: SavedViewCatalogSeeder | undefined,
  defs: readonly CatalogSavedViewDef[],
  refs: CatalogRefs,
  logger?: PinoLogger,
): Promise<void> {
  if (!seeder || defs.length === 0) return;
  for (const def of defs) {
    await skipUnresolved(
      logger,
      { viewId: def.id },
      'catalog.skip_unresolved: список пропущен',
      async () => {
        const resolvedFilter = listFilterSchema.parse(await resolveCatalogRefs(def.filter, refs));
        await seeder.ensureTypeDefaultView(tx, {
          id: def.id,
          name: def.name,
          entity: def.entity,
          typeId: def.typeId,
          filter: resolvedFilter,
          ...(def.sort ? { sort: def.sort } : {}),
          ...(def.group !== undefined ? { group: def.group } : {}),
          ...(def.totals ? { totals: def.totals } : {}),
          columns: def.columns,
        });
      },
    );
  }
}

/**
 * Идемпотентный патч кнопок и действий системных маршрутов проектов (`kind = 'project'`):
 * сначала полностью резолвит все плейсхолдеры до любых записей в БД, затем применяет патч,
 * поднимает ревизию и публикует `WORKFLOW_EVENTS.PUBLISHED`.
 */
export async function seedCatalogProjectWorkflows(
  tx: TransactionClient,
  repo: CatalogRepository,
  patches: readonly CatalogProjectWorkflowPatch[],
  refs: CatalogRefs,
  logger?: PinoLogger,
  events?: EventBus,
): Promise<void> {
  if (patches.length === 0 || typeof repo.findWorkflowByCode !== 'function') return;
  for (const patch of patches) {
    const wf = await repo.findWorkflowByCode(tx, patch.workflowCode);
    if (!wf || wf.customizedAt !== null || wf.catalogRevision >= patch.revision) continue;
    await repo.lockWorkflow(tx, wf.id);
    const state = await repo.seedState(tx, wf.id);
    if (state.customizedAt !== null || state.catalogRevision >= patch.revision) continue;
    await skipUnresolved(
      logger,
      { workflow: patch.workflowCode },
      'catalog.skip_unresolved: патч маршрута проекта пропущен',
      async () => {
        const resolvedTransitions: {
          id: string;
          form?: ReturnType<typeof parseForm>;
          rules?: ReturnType<typeof parseRules>;
        }[] = [];
        for (const trPatch of patch.transitionPatches ?? []) {
          const tr = await repo.findTransition(tx, wf.id, trPatch.code);
          if (!tr || tr.archivedAt !== null) continue;
          const curRules = parseRules(tr.rules);
          const nextSteps = trPatch.steps
            ? await resolveCatalogRefs(trPatch.steps, refs)
            : curRules.steps;
          resolvedTransitions.push({
            id: tr.id,
            ...(trPatch.form !== undefined ? { form: parseForm(trPatch.form) } : {}),
            ...(trPatch.steps !== undefined
              ? { rules: parseRules({ ...curRules, steps: nextSteps }) }
              : {}),
          });
        }
        const stages = new Map<string, string>();
        for (const action of patch.actions ?? []) {
          if (action.stage && !stages.has(action.stage)) {
            const st = await repo.findStage(tx, wf.id, action.stage);
            if (st) stages.set(action.stage, st.id);
          }
          if (action.steps) await resolveCatalogRefs(action.steps, refs);
        }
        for (const item of resolvedTransitions) {
          await repo.patchTransitionFormAndSteps(tx, item.id, {
            ...(item.form !== undefined ? { form: item.form } : {}),
            ...(item.rules !== undefined ? { rules: item.rules } : {}),
          });
        }
        if (patch.actions && patch.actions.length > 0) {
          await seedActions(
            { tx, repo, workflowId: wf.id, workflowCode: patch.workflowCode, stages, refs },
            patch.actions,
          );
        }
        const version = await repo.applyWorkflowRevision(tx, wf.id, patch.revision);
        if (events) {
          await events.emit(
            tx,
            WORKFLOW_EVENTS.PUBLISHED,
            {
              workflowId: wf.id,
              typeIds: [],
              version,
              category: 'project',
              moves: [],
              restates: [],
            },
            { actorId: null, aggregateType: 'workflow', aggregateId: wf.id },
          );
        }
      },
    );
  }
}

/**
 * Идемпотентный «засев один раз» системных типов проектов через порт `PROJECT_TYPE_CATALOG_SEEDER`:
 * резолвит плейсхолдеры `@type:` / `@stage:` / `@action:` / `@dict_item:` / `@field_number:`
 * в дереве папок и схеме работ и передаёт валидированный документ порту.
 */
export async function seedCatalogProjectTypes(
  tx: TransactionClient,
  seeder: ProjectTypeCatalogSeeder | undefined,
  defs: readonly CatalogProjectTypeDef[],
  refs: CatalogRefs,
  logger?: PinoLogger,
): Promise<void> {
  if (!seeder || defs.length === 0) return;
  for (const def of defs) {
    await skipUnresolved(
      logger,
      { projectType: def.code },
      'catalog.skip_unresolved: посев типа проекта пропущен',
      async () => {
        const resolvedTree =
          def.folderTree === undefined
            ? undefined
            : def.folderTree === null
              ? null
              : projectFolderTreeSchema.parse(await resolveCatalogRefs(def.folderTree, refs));
        const resolvedScheme =
          def.scheme === undefined
            ? undefined
            : projectSchemeDocumentSchema.parse(await resolveCatalogRefs(def.scheme, refs));
        await seeder.seedCatalogProjectType(tx, {
          code: def.code,
          revision: def.revision,
          ...(def.fieldIds ? { fieldIds: def.fieldIds } : {}),
          ...(def.form !== undefined ? { form: def.form } : {}),
          ...(def.kindIds !== undefined ? { kindIds: def.kindIds } : {}),
          ...(resolvedTree !== undefined ? { folderTree: resolvedTree } : {}),
          ...(def.roles !== undefined ? { roles: def.roles } : {}),
          ...(resolvedScheme !== undefined ? { scheme: resolvedScheme } : {}),
          ...(def.defaultTabs !== undefined ? { defaultTabs: def.defaultTabs } : {}),
        });
      },
    );
  }
}
