import { vi } from 'vitest';

import type { DictionaryReader } from '../../dictionaries/ports/dictionary-reader.port.js';
import type { FieldDefinitionRow } from '../definitions/definition.mapper.js';
import { FormulaEngineProvider } from '../ports/formula-engine.provider.js';
import type { FormulaRecordData, RecordValuesReader } from '../ports/record-values.port.js';
import { FormulaContextService } from './formula-context.service.js';
import type { FormulaRegistrySnapshot } from './formula-meta.service.js';
import { FormulaValuesService } from './formula-values.service.js';

/** Общие тестовые фикстуры для проверки видимости и выборок `FormulaContextService` (#632). */

/** Создаёт тестовую запись хоста или связанной задачи с базовыми полями. */
export function buildFormulaRecord(
  over: Partial<FormulaRecordData> & { id: string },
): FormulaRecordData {
  return {
    kind: 'task',
    values: {},
    system: {},
    projectId: 'p1',
    parentId: null,
    nodeId: null,
    placeId: 't1',
    confidential: false,
    ...over,
  };
}

/** Создаёт тестовое определение кастомного поля для снимка реестра. */
export function buildFieldDefinition(
  over: Partial<FieldDefinitionRow> & { id: string; number: number },
): FieldDefinitionRow {
  return {
    type: 'task',
    name: 'Ссылка',
    hint: null,
    settings: {},
    defaultValue: null,
    reportIndexed: false,
    isCompany: false,
    sortOrder: 0,
    createdAt: new Date(),
    updatedAt: new Date(),
    bindings: [],
    companyValue: null,
    ...over,
  } as FieldDefinitionRow;
}

/** Создаёт пустой мок читателя справочников. */
export function createStubDictionaryReader(): DictionaryReader {
  return {
    dictionaryRefs: vi.fn(async () => []),
    itemRefs: vi.fn(async () => []),
    activeItemRef: vi.fn(async () => null),
    itemsOf: vi.fn(async () => []),
    dictionaryIdByCode: vi.fn(async () => null),
    activeItemByCode: vi.fn(async () => null),
  };
}

/** По умолчанию определение поля-ссылки на задачу для тестовых снимков. */
export const DEFAULT_REF_FIELD = buildFieldDefinition({ id: 'f-ref', number: 7, type: 'task' });

/** Собирает тестовый снимок реестра атрибутов для формул. */
export function createFormulaSnapshot(
  rows: FieldDefinitionRow[] = [DEFAULT_REF_FIELD],
): FormulaRegistrySnapshot {
  return {
    meta: { byNumber: new Map() },
    byNumber: new Map(rows.map((row) => [row.number, row])),
    byId: new Map(rows.map((row) => [row.id, row])),
    bindingFormulas: new Map(),
  };
}

/** Создаёт экземпляр `FormulaContextService` поверх переданного мока `RecordValuesReader`. */
export function createFormulaContextService(reader: RecordValuesReader): FormulaContextService {
  return new FormulaContextService(
    reader,
    new FormulaEngineProvider(),
    new FormulaValuesService(createStubDictionaryReader()),
  );
}
