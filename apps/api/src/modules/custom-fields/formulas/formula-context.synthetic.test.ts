import { describe, expect, it, vi } from 'vitest';
import type { FormulaNode } from '@nodus/contracts';

import type { DictionaryReader } from '../../dictionaries/ports/dictionary-reader.port.js';
import type { RegistryReader } from '../../registries/ports/registry-reader.port.js';
import { FormulaEngineProvider } from '../ports/formula-engine.provider.js';
import type { FormulaRecordData, RecordValuesReader } from '../ports/record-values.port.js';
import { FormulaContextService } from './formula-context.service.js';
import type { FormulaRegistrySnapshot } from './formula-meta.service.js';
import { FormulaValuesService } from './formula-values.service.js';

const ACTOR = { id: '00000000-0000-4000-8000-000000000001', permissions: [] };
const REG_ID = '00000000-0000-4000-8000-000000000010';
const ROW_ID = '00000000-0000-4000-8000-000000000020';
const PROJ_OPEN = '00000000-0000-4000-8000-000000000030';
const PROJ_SECRET = '00000000-0000-4000-8000-000000000031';
const NODE_SECRET = '00000000-0000-4000-8000-000000000032';
const TASK_HIDDEN = '00000000-0000-4000-8000-000000000040';
const LETTER_HIDDEN = '00000000-0000-4000-8000-000000000050';

const SNAPSHOT: FormulaRegistrySnapshot = {
  byId: new Map(),
  byNumber: new Map(),
  meta: { byNumber: new Map() },
  bindingFormulas: new Map(),
};

const PROJECT_NAME_AST: FormulaNode = {
  kind: 'system',
  entity: 'project',
  source: { kind: 'project' },
  key: 'name',
};

const DICTIONARY_READER: DictionaryReader = {
  dictionaryRefs: vi.fn(async () => []),
  itemRefs: vi.fn(async () => []),
  activeItemRef: vi.fn(async () => null),
  itemsOf: vi.fn(async () => []),
  dictionaryIdByCode: vi.fn(async () => null),
  activeItemByCode: vi.fn(async () => null),
};

/** Создаёт синтетический хост-снимок удалённой строки реестра (`registry_row_deleted`, #636). */
function deletedRowHost(overrides: Partial<FormulaRecordData> = {}): FormulaRecordData {
  return {
    kind: 'registry_row',
    id: ROW_ID,
    projectId: PROJ_OPEN,
    nodeId: null,
    parentId: null,
    letterId: null,
    placeId: REG_ID,
    confidential: false,
    values: {},
    system: {},
    ...overrides,
  };
}

/** Собирает FormulaContextService с управляемыми моками видимости для тестов hostData. */
function makeContextService(opts: {
  canViewRegistry?: boolean;
  withRegistryReader?: boolean;
  visibleProjectIds?: readonly string[];
  visibleNodeIds?: readonly string[];
  visibleTaskIds?: readonly string[];
  visibleLetterIds?: readonly string[];
}) {
  const visibleProjects = new Set(opts.visibleProjectIds ?? [PROJ_OPEN]);
  const visibleNodes = new Set(opts.visibleNodeIds ?? []);
  const visibleTasks = new Set(opts.visibleTaskIds ?? []);
  const visibleLetters = new Set(opts.visibleLetterIds ?? []);

  const reader: RecordValuesReader = {
    record: vi.fn(async (kind, id, readOpts): Promise<FormulaRecordData | null> => {
      if (kind === 'project') {
        if (readOpts?.actor && !visibleProjects.has(id)) return null;
        return {
          kind: 'project',
          id,
          projectId: id,
          nodeId: null,
          parentId: null,
          placeId: null,
          confidential: false,
          values: {},
          system: { name: id === PROJ_SECRET ? 'Секретный объект' : 'Открытый объект' },
        };
      }
      if (kind === 'node') {
        if (readOpts?.actor && !visibleNodes.has(id)) return null;
        return {
          kind: 'node',
          id,
          projectId: id === NODE_SECRET ? PROJ_SECRET : PROJ_OPEN,
          nodeId: null,
          parentId: null,
          placeId: 'k1',
          confidential: false,
          values: {},
          system: {},
        };
      }
      if (kind === 'task') {
        if (readOpts?.actor && !visibleTasks.has(id)) return null;
        return {
          kind: 'task',
          id,
          projectId: PROJ_OPEN,
          nodeId: null,
          parentId: null,
          placeId: null,
          confidential: false,
          values: {},
          system: {},
        };
      }
      if (kind === 'letter') {
        if (readOpts?.actor && !visibleLetters.has(id)) return null;
        return {
          kind: 'letter',
          id,
          projectId: PROJ_OPEN,
          nodeId: null,
          parentId: null,
          placeId: null,
          confidential: false,
          values: {},
          system: {},
        };
      }
      return null;
    }),
    subtasks: vi.fn(async () => []),
    relatedTasks: vi.fn(async () => []),
    nodeTasks: vi.fn(async () => []),
    projectNodes: vi.fn(async () => []),
  };
  const registryReader =
    opts.withRegistryReader === false
      ? undefined
      : ({
          canViewRegistry: vi.fn(async () => opts.canViewRegistry ?? true),
        } as unknown as RegistryReader);

  const service = new FormulaContextService(
    reader,
    new FormulaEngineProvider(),
    new FormulaValuesService(DICTIONARY_READER),
    undefined,
    registryReader,
  );
  return { service, reader, registryReader };
}

describe('FormulaContextService: видимость синтетического hostData (#636)', () => {
  it('разрешает снимок удалённой строки, когда актор видит реестр и проект', async () => {
    const { service } = makeContextService({
      canViewRegistry: true,
      visibleProjectIds: [PROJ_OPEN],
    });
    const ctx = await service.build({
      hostKind: 'registry_row',
      hostId: ROW_ID,
      asts: [PROJECT_NAME_AST],
      snapshot: SNAPSHOT,
      actor: ACTOR,
      hostData: deletedRowHost(),
    });
    expect(ctx).not.toBeNull();
    expect(ctx?.resolver.single({ kind: 'project' })?.system?.('name')).toBe('Открытый объект');
  });

  it('блокирует (null) снимок из секретного проекта, скрытой папки, задачи, письма или закрытого реестра', async () => {
    // 1. Секретный проект → return null до чтения projectNodes.
    const secretProj = makeContextService({ visibleProjectIds: [PROJ_OPEN] });
    expect(
      await secretProj.service.build({
        hostKind: 'registry_row',
        hostId: ROW_ID,
        asts: [PROJECT_NAME_AST],
        snapshot: SNAPSHOT,
        actor: ACTOR,
        hostData: deletedRowHost({ projectId: PROJ_SECRET }),
      }),
    ).toBeNull();
    expect(secretProj.reader.projectNodes).not.toHaveBeenCalled();

    // 2. Скрытая папка секретного проекта.
    const secretNode = makeContextService({ visibleProjectIds: [PROJ_OPEN], visibleNodeIds: [] });
    expect(
      await secretNode.service.build({
        hostKind: 'registry_row',
        hostId: ROW_ID,
        asts: [PROJECT_NAME_AST],
        snapshot: SNAPSHOT,
        actor: ACTOR,
        hostData: deletedRowHost({ nodeId: NODE_SECRET }),
      }),
    ).toBeNull();

    // 3. Скрытая/конфиденциальная задача или письмо.
    const hiddenTask = makeContextService({ visibleTaskIds: [] });
    expect(
      await hiddenTask.service.build({
        hostKind: 'registry_row',
        hostId: ROW_ID,
        asts: [PROJECT_NAME_AST],
        snapshot: SNAPSHOT,
        actor: ACTOR,
        hostData: deletedRowHost({ parentId: TASK_HIDDEN }),
      }),
    ).toBeNull();

    const hiddenLetter = makeContextService({ visibleLetterIds: [] });
    expect(
      await hiddenLetter.service.build({
        hostKind: 'registry_row',
        hostId: ROW_ID,
        asts: [PROJECT_NAME_AST],
        snapshot: SNAPSHOT,
        actor: ACTOR,
        hostData: deletedRowHost({ letterId: LETTER_HIDDEN }),
      }),
    ).toBeNull();

    // 4. Закрытый реестр или отсутствие REGISTRY_READER (fail-closed).
    const closedReg = makeContextService({ canViewRegistry: false });
    expect(
      await closedReg.service.build({
        hostKind: 'registry_row',
        hostId: ROW_ID,
        asts: [PROJECT_NAME_AST],
        snapshot: SNAPSHOT,
        actor: ACTOR,
        hostData: deletedRowHost(),
      }),
    ).toBeNull();

    const noReader = makeContextService({ withRegistryReader: false });
    expect(
      await noReader.service.build({
        hostKind: 'registry_row',
        hostId: ROW_ID,
        asts: [PROJECT_NAME_AST],
        snapshot: SNAPSHOT,
        actor: ACTOR,
        hostData: deletedRowHost(),
      }),
    ).toBeNull();
  });
});
