import { describe, expect, it, vi } from 'vitest';
import type { CustomFieldDefinition } from '@nodus/contracts';

import type { ConditionRecordData } from '../../../custom-fields/ports/condition-records.port.js';
import type { ProjectActor } from '../../../projects/ports/project-reader.port.js';
import { PICK_OPTIONS_LIMIT, StepPickOptions } from './step-pick-options.service.js';

/** Варианты галочек окна дозаполнения (#436): подразделения, сотрудники,
 *  варианты справочника и ссылки на записи — с подписями и видимостью. */

const TX = { tx: true } as never;
const FIELD = '00000000-0000-4000-8000-0000000000c1';
const ACTOR: ProjectActor = { id: 'bob', permissions: [] };

const source = (values: ConditionRecordData['values'] = {}): ConditionRecordData => ({
  kind: 'task',
  id: 'task-1',
  name: 'Комплект АР',
  typeId: null,
  stageId: null,
  values,
  projectId: null,
  parentId: null,
  nodeId: null,
});

const definition = (type: string, settings: Record<string, unknown> = {}): CustomFieldDefinition =>
  ({ id: FIELD, type, settings }) as unknown as CustomFieldDefinition;

function harness(opts: { definition?: CustomFieldDefinition | null } = {}) {
  const org = {
    departmentRefs: vi.fn(async (ids: string[]) =>
      ids
        .filter((id) => id !== 'gone')
        .map((id) => ({ id, name: `Отдел ${id}`, isActive: id !== 'archived' })),
    ),
    headsOf: vi.fn(async () => new Map<string, string>()),
  };
  const users = {
    filterActiveUserIds: vi.fn(async (ids: string[]) => ids.filter((id) => id !== 'gone')),
    findRefs: vi.fn(async (ids: string[]) =>
      ids.map((id) => ({ id, displayName: `Сотрудник ${id}`, avatarUrl: null })),
    ),
  };
  const dictionaries = {
    itemsOf: vi.fn(async () => [
      { id: 'i1', name: 'АР', isActive: true },
      { id: 'i2', name: 'КЖ', isActive: true },
      { id: 'i3', name: 'ВК', isActive: false },
    ]),
  };
  const registry = {
    definitions: vi.fn(async () => {
      const def =
        opts.definition === undefined ? definition('user', { multiple: true }) : opts.definition;
      return def ? [def] : [];
    }),
  };
  const tasks = {
    visibleForMany: vi.fn(async (ids: string[]) => new Set(ids.filter((id) => id !== 'hidden'))),
    refs: vi.fn(async (ids: string[]) => ids.map((id) => ({ id, name: `Задача ${id}` }))),
  };
  const letters = {
    visibleForMany: vi.fn(async (ids: string[]) => new Set(ids)),
    refs: vi.fn(async (ids: string[]) => ids.map((id) => ({ id, name: `Письмо ${id}` }))),
  };
  const nodes = {
    visibleForMany: vi.fn(async (ids: string[]) => new Set(ids)),
    refs: vi.fn(async (ids: string[]) => ids.map((id) => ({ id, name: `Папка ${id}` }))),
  };
  const service = new StepPickOptions(
    org as never,
    users as never,
    dictionaries as never,
    registry as never,
    tasks as never,
    letters as never,
    nodes as never,
  );
  return { service, org, users, dictionaries, registry, tasks, letters, nodes };
}

describe('StepPickOptions — подразделения шага (#436)', () => {
  const pick = (ids: string[]) => ({ kind: 'departments' as const, ids });

  it('только перечисленные в шаге, порядок шага, value — id, label — название', async () => {
    const { service, org } = harness();
    await expect(service.options(TX, source(), pick(['d2', 'd1']), ACTOR)).resolves.toEqual([
      { value: 'd2', label: 'Отдел d2' },
      { value: 'd1', label: 'Отдел d1' },
    ]);
    expect(org.departmentRefs).toHaveBeenCalledWith(['d2', 'd1'], TX);
  });

  it('архивное, удалённое и повторённое подразделение пропущены', async () => {
    const { service } = harness();
    await expect(
      service.options(TX, source(), pick(['d1', 'archived', 'gone', 'd2', 'd1']), ACTOR),
    ).resolves.toEqual([
      { value: 'd1', label: 'Отдел d1' },
      { value: 'd2', label: 'Отдел d2' },
    ]);
  });

  it('headsOf — руководители подразделений через тот же порт', async () => {
    const { service, org } = harness();
    org.headsOf.mockResolvedValue(new Map([['d1', 'u1']]));
    await expect(service.headsOf(['d1'], TX)).resolves.toEqual(new Map([['d1', 'u1']]));
  });
});

describe('StepPickOptions — сотрудники значения (#436)', () => {
  it('действующие сотрудники с подписями в порядке значения', async () => {
    const { service, users } = harness({ definition: definition('user', { multiple: true }) });
    const options = await service.options(
      TX,
      source({ [FIELD]: ['u2', 'gone', 'u1'] }),
      { kind: 'field', field: `cf.${FIELD}` },
      ACTOR,
    );
    expect(options).toEqual([
      { value: 'u2', label: 'Сотрудник u2' },
      { value: 'u1', label: 'Сотрудник u1' },
    ]);
    expect(users.filterActiveUserIds).toHaveBeenCalledWith(['u2', 'gone', 'u1'], TX);
  });

  it('одиночный сотрудник — один вариант', async () => {
    const { service } = harness({ definition: definition('user') });
    await expect(
      service.options(
        TX,
        source({ [FIELD]: 'u1' }),
        { kind: 'field', field: `cf.${FIELD}` },
        ACTOR,
      ),
    ).resolves.toEqual([{ value: 'u1', label: 'Сотрудник u1' }]);
  });
});

describe('StepPickOptions — варианты справочника (#436)', () => {
  it('действующие варианты по порядку плюс стоящий в записи архивный', async () => {
    const { service, dictionaries } = harness({
      definition: definition('enum', { dictionaryId: 'dict-1', multiple: true }),
    });
    const options = await service.options(
      TX,
      source({ [FIELD]: ['i1', 'i3'] }),
      { kind: 'field', field: `cf.${FIELD}` },
      ACTOR,
    );
    expect(options).toEqual([
      { value: 'i1', label: 'АР' },
      { value: 'i2', label: 'КЖ' },
      { value: 'i3', label: 'ВК' },
    ]);
    expect(dictionaries.itemsOf).toHaveBeenCalledWith('dict-1', TX);
  });

  it('справочник не задан — вариантов нет', async () => {
    const { service, dictionaries } = harness({ definition: definition('enum') });
    await expect(
      service.options(
        TX,
        source({ [FIELD]: 'i1' }),
        { kind: 'field', field: `cf.${FIELD}` },
        ACTOR,
      ),
    ).resolves.toEqual([]);
    expect(dictionaries.itemsOf).not.toHaveBeenCalled();
  });
});

describe('StepPickOptions — ссылки на записи (#436)', () => {
  it('задача: только видимая нажавшему, подпись — название', async () => {
    const { service, tasks } = harness({ definition: definition('task') });
    const options = await service.options(
      TX,
      source({ [FIELD]: ['t1', 'hidden'] }),
      { kind: 'field', field: `cf.${FIELD}` },
      ACTOR,
    );
    expect(options).toEqual([{ value: 't1', label: 'Задача t1' }]);
    expect(tasks.visibleForMany).toHaveBeenCalledWith(['t1', 'hidden'], ACTOR);
  });

  it('письмо и папка — названия из портов владельцев', async () => {
    const letter = harness({ definition: definition('letter') });
    await expect(
      letter.service.options(
        TX,
        source({ [FIELD]: 'l1' }),
        { kind: 'field', field: `cf.${FIELD}` },
        ACTOR,
      ),
    ).resolves.toEqual([{ value: 'l1', label: 'Письмо l1' }]);
    const node = harness({ definition: definition('node') });
    await expect(
      node.service.options(
        TX,
        source({ [FIELD]: 'f1' }),
        { kind: 'field', field: `cf.${FIELD}` },
        ACTOR,
      ),
    ).resolves.toEqual([{ value: 'f1', label: 'Папка f1' }]);
  });
});

describe('StepPickOptions — сотрудники нажавшего (#463)', () => {
  it('списка источник `employees` не отдаёт: людей окно выбирает само', async () => {
    const { service, users } = harness();
    await expect(service.options(TX, source(), { kind: 'employees' }, ACTOR)).resolves.toEqual([]);
    expect(users.filterActiveUserIds).not.toHaveBeenCalled();
  });

  it('pickedOf: действующие сотрудники в порядке присланных, без дублей', async () => {
    const { service, users } = harness();
    await expect(service.pickedOf(TX, ['u2', 'gone', 'u1', 'u2'])).resolves.toEqual([
      { value: 'u2', label: 'Сотрудник u2' },
      { value: 'u1', label: 'Сотрудник u1' },
    ]);
    expect(users.filterActiveUserIds).toHaveBeenCalledWith(['u2', 'gone', 'u1'], TX);
  });

  it('pickedOf без значений — вариантов нет и порт не спрашивается', async () => {
    const { service, users } = harness();
    await expect(service.pickedOf(TX, [])).resolves.toEqual([]);
    expect(users.filterActiveUserIds).not.toHaveBeenCalled();
  });

  it('pickedOf: больше потолка значений — обрезаем с сохранением порядка', async () => {
    const { service } = harness();
    const ids = Array.from({ length: PICK_OPTIONS_LIMIT + 5 }, (_row, index) => `u${index}`);
    const options = await service.pickedOf(TX, ids);
    expect(options).toHaveLength(PICK_OPTIONS_LIMIT);
    expect(options[0]?.value).toBe('u0');
  });
});

describe('StepPickOptions — пустой источник (#436)', () => {
  it('пустое поле — вариантов нет', async () => {
    const { service, users } = harness({ definition: definition('user', { multiple: true }) });
    await expect(
      service.options(TX, source(), { kind: 'field', field: `cf.${FIELD}` }, ACTOR),
    ).resolves.toEqual([]);
    expect(users.filterActiveUserIds).not.toHaveBeenCalled();
  });

  it('поля нет в реестре — вариантов нет', async () => {
    const { service } = harness({ definition: null });
    await expect(
      service.options(
        TX,
        source({ [FIELD]: 'u1' }),
        { kind: 'field', field: `cf.${FIELD}` },
        ACTOR,
      ),
    ).resolves.toEqual([]);
  });

  it('тип поля галочек не даёт (подразделение, проект) — вариантов нет', async () => {
    const { service } = harness({ definition: definition('department') });
    await expect(
      service.options(
        TX,
        source({ [FIELD]: 'd1' }),
        { kind: 'field', field: `cf.${FIELD}` },
        ACTOR,
      ),
    ).resolves.toEqual([]);
  });

  it('больше потолка значений — обрезаем с сохранением порядка', async () => {
    const { service } = harness({ definition: definition('user', { multiple: true }) });
    const ids = Array.from({ length: PICK_OPTIONS_LIMIT + 5 }, (_row, index) => `u${index}`);
    const options = await service.options(
      TX,
      source({ [FIELD]: ids }),
      { kind: 'field', field: `cf.${FIELD}` },
      ACTOR,
    );
    expect(options).toHaveLength(PICK_OPTIONS_LIMIT);
    expect(options[0]?.value).toBe('u0');
  });
});
