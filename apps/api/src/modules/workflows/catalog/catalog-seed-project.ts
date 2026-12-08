import {
  listFilterSchema,
  OUTGOING_FIELD_IDS,
  projectFolderTreeSchema,
  projectSchemeDocumentSchema,
} from '@nodus/contracts';
import type { PinoLogger } from 'nestjs-pino';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type { CustomFieldRegistry } from '../../custom-fields/ports/custom-field-registry.port.js';
import type { DictionaryReader } from '../../dictionaries/ports/dictionary-reader.port.js';
import type { NodeRefReader } from '../../projects/ports/node-ref-reader.port.js';
import type { ProjectTypeCatalogSeeder } from '../../projects/ports/project-type-catalog-seeder.port.js';
import type { SavedViewCatalogSeeder } from '../../views/ports/saved-view-catalog-seeder.port.js';
import { parseForm } from '../workflow/transition-form.js';
import { parseRules } from '../workflow/transition-rules.js';
import type {
  CatalogProcessType,
  CatalogProjectTypeDef,
  CatalogProjectWorkflowPatch,
  CatalogSavedViewDef,
} from './catalog-content.js';
import {
  CatalogPlaceholderError,
  createCatalogRefs,
  resolveCatalogRefs,
  type CatalogRefs,
  type CatalogRefsSource,
} from './catalog-refs.js';
import type { CatalogTypeConfigPatch } from './catalog-repo.types.js';
import { seedActions } from './catalog-seed.js';
import type { CatalogRepository } from './catalog.repository.js';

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
 * применяется ТОЛЬКО если маршрут не правили руками (`customizedAt === null`) и его
 * `catalogRevision < patch.revision`.
 */
export async function seedCatalogProjectWorkflows(
  tx: TransactionClient,
  repo: CatalogRepository,
  patches: readonly CatalogProjectWorkflowPatch[],
  refs: CatalogRefs,
  logger?: PinoLogger,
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
        for (const trPatch of patch.transitionPatches ?? []) {
          const tr = await repo.findTransition(tx, wf.id, trPatch.code);
          if (!tr || tr.archivedAt !== null) continue;
          const curRules = parseRules(tr.rules);
          const nextSteps = trPatch.steps
            ? await resolveCatalogRefs(trPatch.steps, refs)
            : curRules.steps;
          const nextRules = parseRules({ ...curRules, steps: nextSteps });
          const nextForm = trPatch.form !== undefined ? parseForm(trPatch.form) : undefined;
          await repo.patchTransitionFormAndSteps(tx, tr.id, {
            ...(nextForm !== undefined ? { form: nextForm } : {}),
            ...(trPatch.steps !== undefined ? { rules: nextRules } : {}),
          });
        }
        if (patch.actions && patch.actions.length > 0) {
          const stages = new Map<string, string>();
          for (const action of patch.actions) {
            if (action.stage && !stages.has(action.stage)) {
              const st = await repo.findStage(tx, wf.id, action.stage);
              if (st) stages.set(action.stage, st.id);
            }
          }
          await seedActions(
            { tx, repo, workflowId: wf.id, workflowCode: patch.workflowCode, stages, refs },
            patch.actions,
          );
        }
        await repo.applyWorkflowRevision(tx, wf.id, patch.revision);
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

/** Вычисляет `excludedProjectTypeIds` для типа с ограничением `allowedProjectTypeIds` (#665). */
export function computeExcludedProjectTypeIds(
  allowedProjectTypeIds: readonly string[] | undefined,
  liveProjectTypeIds: readonly string[],
): string[] {
  if (!allowedProjectTypeIds) return [];
  const allowed = new Set(allowedProjectTypeIds);
  return liveProjectTypeIds.filter((id) => !allowed.has(id));
}

/** Собирает патч `config` типа процесса для `applyTypeRevision`, если каталог задаёт область или вкладки. */
export function buildTypeConfigPatch(
  typeDef: CatalogProcessType,
  liveProjectTypeIds: readonly string[],
): CatalogTypeConfigPatch | undefined {
  if (typeDef.allowedProjectTypeIds === undefined && typeDef.defaultTabs === undefined) {
    return undefined;
  }
  return {
    ...(typeDef.allowedProjectTypeIds !== undefined
      ? {
          excludedProjectTypeIds: computeExcludedProjectTypeIds(
            typeDef.allowedProjectTypeIds,
            liveProjectTypeIds,
          ),
        }
      : {}),
    ...(typeDef.defaultTabs !== undefined ? { defaultTabs: typeDef.defaultTabs } : {}),
  };
}

/** Идемпотентно создаёт или находит все типы процессов системного каталога и возвращает карту `code -> id`. */
export async function ensureCatalogProcessTypes(params: {
  tx: TransactionClient;
  repo: CatalogRepository;
  logger: PinoLogger;
  nodeKinds: NodeRefReader;
  customFields?: CustomFieldRegistry;
  entries: readonly { type: CatalogProcessType }[];
  liveProjectTypeIds: readonly string[];
}): Promise<Map<string, string>> {
  const { tx, repo, logger, nodeKinds, customFields, entries, liveProjectTypeIds } = params;
  const typeIds = new Map<string, string>();
  for (const { type: typeDef } of entries) {
    const series = typeDef.numbering ? await repo.ensureSeries(tx, typeDef.numbering) : null;
    const folderKindId = typeDef.folderKindName
      ? await nodeKinds.kindIdByName(typeDef.folderKindName)
      : null;
    const excludedProjectTypeIds = computeExcludedProjectTypeIds(
      typeDef.allowedProjectTypeIds,
      liveProjectTypeIds,
    );
    const config: Record<string, unknown> = {
      creation: {
        excludedProjectTypeIds,
        folderKindId,
        withoutProject: typeDef.withoutProject ?? true,
      },
      ...(typeDef.defaultTabs ? { defaultTabs: [...typeDef.defaultTabs] } : {}),
      ...(series ? { numbering: { seriesId: series.id } } : {}),
    };
    const { code, name, category, icon, color, description, templates } = typeDef;
    const type = await repo.ensureType(tx, {
      code,
      name,
      category,
      direction: typeDef.direction ?? null,
      icon,
      color,
      description,
      config,
      fallbackOnNameClash: Boolean(templates?.length),
    });
    if (!type) {
      logger.warn({ type: code, name }, 'catalog.skip_name_clash: имя занято');
      continue;
    }
    typeIds.set(typeDef.code, type.id);
    if (typeDef.code === 'letter-outgoing' && customFields?.ensureBindings) {
      const allDefs = await customFields.definitions({}, tx);
      const wanted = [OUTGOING_FIELD_IDS.approvers, OUTGOING_FIELD_IDS.signers].filter((id) =>
        allDefs.some((d) => d.id === id),
      );
      if (wanted.length > 0) {
        await customFields.ensureBindings({ kind: 'process_type', id: type.id }, wanted, tx);
      }
    }
  }
  return typeIds;
}

/** Собирает `CatalogRefs` с резолверами чужих переходов/стадий/действий и элементов справочников. */
export function buildRuntimeCatalogRefs(params: {
  tx: TransactionClient;
  repo: CatalogRepository;
  dictionaries?: DictionaryReader;
  workflowCode: string;
  stages: ReadonlyMap<string, string>;
  transitions: ReadonlyMap<string, string>;
  templates: ReadonlyMap<string, string>;
  types: ReadonlyMap<string, string>;
  fieldNumbers: ReadonlyMap<string, number>;
}): CatalogRefs {
  const { tx, repo, dictionaries, ...base } = params;
  const source: CatalogRefsSource = {
    ...base,
    foreignTransition: async (wfCode, code) => {
      const wfId = await repo.findWorkflowIdByCode(tx, wfCode);
      if (!wfId) return null;
      const row = await repo.findTransition(tx, wfId, code);
      return row && row.archivedAt === null ? row.id : null;
    },
    foreignStage: async (wfCode, code) => {
      const wfId = await repo.findWorkflowIdByCode(tx, wfCode);
      if (!wfId) return null;
      const row = await repo.findStage(tx, wfId, code);
      return row && row.archivedAt === null ? row.id : null;
    },
    foreignAction: async (wfCode, code) => {
      const wfId = await repo.findWorkflowIdByCode(tx, wfCode);
      if (!wfId) return null;
      const row = await repo.findAction(tx, wfId, code);
      return row && row.archivedAt === null ? row.id : null;
    },
    dictItem: async (dictCode, itemCode) => {
      if (!dictionaries) return null;
      const item = await dictionaries.activeItemByCode(dictCode, itemCode, tx);
      return item?.id ?? null;
    },
  };
  return createCatalogRefs(source);
}
