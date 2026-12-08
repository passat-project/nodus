import { OUTGOING_FIELD_IDS } from '@nodus/contracts';
import type { PinoLogger } from 'nestjs-pino';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type { CustomFieldRegistry } from '../../custom-fields/ports/custom-field-registry.port.js';
import type { DictionaryReader } from '../../dictionaries/ports/dictionary-reader.port.js';
import type { NodeRefReader } from '../../projects/ports/node-ref-reader.port.js';
import type { CatalogProcessType } from './catalog-content.js';
import { createCatalogRefs, type CatalogRefs, type CatalogRefsSource } from './catalog-refs.js';
import type { CatalogTypeConfigPatch } from './catalog-repo.types.js';
import type { CatalogRepository } from './catalog.repository.js';

/**
 * Хелперы создания системных типов процессов и сборки резолвера плейсхолдеров каталога
 * (`@type:`, `@stage:`, `@action:`, `@transition:`, `@dict_item:`, `@field_number:`).
 */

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
