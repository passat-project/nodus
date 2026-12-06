import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_REGISTRY_ACCESS,
  type AuthUser,
  type CustomFieldDefinition,
  type CustomFieldRef,
} from '@nodus/contracts';

import type { UserProfileReader } from '../../core/ports/user-profile.port.js';
import type { CustomFieldRegistry } from '../custom-fields/ports/custom-field-registry.port.js';
import type { FormulaCells } from '../custom-fields/ports/formula-cells.port.js';
import type { ProjectReader } from '../projects/ports/project-reader.port.js';
import type { TaskRefReader } from '../tasks/ports/task-ref-reader.port.js';
import type { RegistryRecord } from './registries.repository.js';
import { computeRegistryRowDisplayTitle, RegistryRowsHydrator } from './registry-rows-hydrator.js';
import type { RegistryRowRecord } from './registry-rows.repository.js';

const NOW = new Date('2026-12-03T10:00:00.000Z');
const REG_ID = '00000000-0000-4000-8000-000000000010';
const USER_ID = '00000000-0000-4000-8000-000000000001';
const OTHER_USER = '00000000-0000-4000-8000-000000000002';
const PROJ_ID = '00000000-0000-4000-8000-000000000030';
const NODE_ID = '00000000-0000-4000-8000-000000000031';
const TASK_ID = '00000000-0000-4000-8000-000000000040';
const TASK_HIDDEN = '00000000-0000-4000-8000-000000000041';
const FIELD_TITLE = '00000000-0000-4000-8000-000000000101';
const FIELD_COUNTER = '00000000-0000-4000-8000-000000000102';
const FIELD_FORMULA = '00000000-0000-4000-8000-000000000103';
const FIELD_REFS = '00000000-0000-4000-8000-000000000104';
const REF_A = '00000000-0000-4000-8000-000000000201';
const REF_B = '00000000-0000-4000-8000-000000000202';

const user: AuthUser = {
  id: USER_ID,
  email: 'u@nodus.by',
  displayName: 'Иван',
  permissions: [],
} as AuthUser;

/** Создаёт определение поля заданного типа. */
function def(id: string, type: CustomFieldDefinition['type']): CustomFieldDefinition {
  return {
    id,
    number: 1,
    type,
    name: id,
    hint: null,
    settings: {},
    dictionary: null,
    defaultValue: null,
    defaultRefs: [],
    reportIndexed: false,
    isCompany: false,
    companyValue: null,
    bindings: {
      processTypeIds: [],
      projectTypeIds: [],
      nodeKindIds: [],
      registryIds: [REG_ID],
      employeeCard: false,
    },
    sortOrder: 0,
    createdAt: NOW.toISOString(),
    updatedAt: NOW.toISOString(),
  };
}

/** Создаёт запись реестра. */
function makeRegistry(titleFieldId: string | null = FIELD_TITLE): RegistryRecord {
  return {
    id: REG_ID,
    name: 'Журнал',
    description: null,
    icon: null,
    color: null,
    accessJson: DEFAULT_REGISTRY_ACCESS as never,
    formJson: { fields: [] } as never,
    titleFieldId,
    code: null,
    appendOnly: false,
    customizedAt: null,
    catalogRevision: 0,
    archivedAt: null,
    createdBy: USER_ID,
    createdAt: NOW,
    updatedAt: NOW,
  };
}

/** Создаёт запись строки реестра. */
function makeRow(overrides: Partial<RegistryRowRecord> = {}): RegistryRowRecord {
  return {
    id: '00000000-0000-4000-8000-000000000020',
    registryId: REG_ID,
    projectId: PROJ_ID,
    nodeId: NODE_ID,
    taskId: TASK_ID,
    letterId: null,
    customFields: {
      [FIELD_TITLE]: 'Основная запись',
      [FIELD_FORMULA]: 'устарело',
      [FIELD_REFS]: [REF_A],
    } as never,
    createdBy: USER_ID,
    annulledAt: null,
    annulledBy: null,
    annulReason: null,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

/** Собирает гидратор и возвращает его мок-порты. */
function makeHydrator(
  opts: {
    formulaStates?: Map<
      string,
      { values: Record<string, unknown>; formulas: Record<string, unknown> }
    >;
    allRefs?: CustomFieldRef[];
  } = {},
) {
  const profiles = {
    findRefs: vi.fn(async () => [{ id: USER_ID, displayName: 'Иван Петров', avatarUrl: null }]),
  };
  const projects = {
    refsFor: vi.fn(async () => [{ id: PROJ_ID, name: 'Объект Альфа' }]),
  };
  const tasks = {
    refs: vi.fn(async () => [
      { id: TASK_ID, number: 42, name: 'Проверить узел', deleted: false },
      { id: TASK_HIDDEN, number: 43, name: 'Скрытая', deleted: false },
    ]),
    visibleForMany: vi.fn(async () => new Set([TASK_ID])),
  };
  const cfRegistry = {
    refsMany: vi.fn(
      async () => opts.allRefs ?? [{ kind: 'user', id: REF_A, name: 'Алексей' } as CustomFieldRef],
    ),
  };
  const formulaCells = {
    stateFor: vi.fn(async () => opts.formulaStates ?? new Map()),
  };
  const nodes = {
    refs: vi.fn(async () => [{ id: NODE_ID, name: 'Раздел АР', deleted: false }]),
    visibleForMany: vi.fn(async () => new Set([NODE_ID])),
  };
  const letters = {
    refs: vi.fn(async () => []),
    visibleForMany: vi.fn(async () => new Set<string>()),
  };
  const hydrator = new RegistryRowsHydrator(
    profiles as unknown as UserProfileReader,
    projects as unknown as ProjectReader,
    tasks as unknown as TaskRefReader,
    cfRegistry as unknown as CustomFieldRegistry,
    formulaCells as unknown as FormulaCells,
    nodes as never,
    letters as never,
  );
  return { hydrator, profiles, projects, tasks, cfRegistry, formulaCells };
}

describe('computeRegistryRowDisplayTitle (#636)', () => {
  it('выбирает titleFieldId (строка/число), иначе counter+text, иначе первое поле или фолбэк', () => {
    const defs = [
      def(FIELD_COUNTER, 'counter'),
      def(FIELD_TITLE, 'text'),
      def(FIELD_FORMULA, 'number'),
    ];
    expect(
      computeRegistryRowDisplayTitle(
        { titleFieldId: FIELD_TITLE, name: 'Реестр' },
        { [FIELD_TITLE]: '  Заголовок  ' },
        defs,
        '12345678-aa',
      ),
    ).toBe('Заголовок');
    expect(
      computeRegistryRowDisplayTitle(
        { titleFieldId: FIELD_FORMULA, name: 'Реестр' },
        { [FIELD_FORMULA]: 77 },
        defs,
        '12345678-aa',
      ),
    ).toBe('77');
    expect(
      computeRegistryRowDisplayTitle(
        { titleFieldId: null, name: 'Реестр' },
        { [FIELD_COUNTER]: '005', [FIELD_TITLE]: 'Письмо' },
        defs,
        '12345678-aa',
      ),
    ).toBe('005 · Письмо');
    expect(
      computeRegistryRowDisplayTitle(
        { titleFieldId: null, name: 'Реестр' },
        { [FIELD_FORMULA]: 99 },
        defs,
        '12345678-aa',
      ),
    ).toBe('99');
    expect(
      computeRegistryRowDisplayTitle(
        { titleFieldId: null, name: 'Реестр' },
        {},
        defs,
        '12345678-aa',
      ),
    ).toBe('Реестр #12345678');
  });
});

describe('RegistryRowsHydrator (#636)', () => {
  it('hydrateMany: возвращает [] для пустого входа без обращений к портам', async () => {
    const { hydrator, profiles, formulaCells, cfRegistry } = makeHydrator();
    const res = await hydrator.hydrateMany(user, makeRegistry(), [], []);
    expect(res).toEqual([]);
    expect(profiles.findRefs).not.toHaveBeenCalled();
    expect(formulaCells.stateFor).not.toHaveBeenCalled();
    expect(cfRegistry.refsMany).not.toHaveBeenCalled();
  });

  it('hydrateMany: гидрирует авторов, видимый контекст, свежие формулы и ссылки каждой строки', async () => {
    const row1 = makeRow({
      customFields: {
        [FIELD_TITLE]: 'Строка 1',
        [FIELD_FORMULA]: 'старое',
        [FIELD_REFS]: REF_A,
      } as never,
    });
    const row2 = makeRow({
      id: '00000000-0000-4000-8000-000000000021',
      projectId: null,
      nodeId: null,
      taskId: TASK_HIDDEN,
      createdBy: OTHER_USER,
      customFields: { [FIELD_TITLE]: 'Строка 2', [FIELD_REFS]: [REF_B] } as never,
    });
    const formulaStates = new Map([
      [
        row1.id,
        {
          values: { [FIELD_FORMULA]: null, [FIELD_TITLE]: 'Обновлено формулой' },
          formulas: { [FIELD_TITLE]: { formula: '=1' } },
        },
      ],
    ]);
    const allRefs = [
      { kind: 'user', id: REF_A, name: 'Алексей' } as CustomFieldRef,
      { kind: 'user', id: REF_B, name: 'Борис' } as CustomFieldRef,
    ];
    const { hydrator } = makeHydrator({ formulaStates, allRefs });

    const [first, second] = await hydrator.hydrateMany(
      user,
      makeRegistry(),
      [row1, row2],
      [def(FIELD_TITLE, 'text'), def(FIELD_FORMULA, 'text')],
    );

    expect(first?.createdBy.displayName).toBe('Иван Петров');
    expect(first?.context).toEqual({
      project: { id: PROJ_ID, name: 'Объект Альфа' },
      node: { id: NODE_ID, name: 'Раздел АР' },
      task: { id: TASK_ID, number: 42, title: 'Проверить узел' },
      letter: null,
    });
    expect(first?.customFields).toEqual({
      [FIELD_TITLE]: 'Обновлено формулой',
      [FIELD_REFS]: REF_A,
    });
    expect(first?.customFieldFormulas).toEqual({ [FIELD_TITLE]: { formula: '=1' } });
    expect(first?.customFieldRefs.map((r) => r.id)).toEqual([REF_A]);

    expect(second?.createdBy).toEqual({ id: OTHER_USER, displayName: '', avatarUrl: null });
    expect(second?.context.task).toBeNull();
    expect(second?.customFieldRefs.map((r) => r.id)).toEqual([REF_B]);
  });
});
