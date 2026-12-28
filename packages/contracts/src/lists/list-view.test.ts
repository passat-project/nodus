import { describe, expect, it } from 'vitest';

import { customFieldKey } from '../custom-fields/custom-field-key.js';
import {
  CSV_EXPORT,
  LIST_SYSTEM_FIELDS_BY_ENTITY,
  LIST_VIEW_LIMITS,
  createListExportBodySchema,
  createSavedViewBodySchema,
  hasListExt,
  jsonQueryParam,
  listFieldSchema,
  listFilterSchema,
  listFoldersQuerySchema,
  listGroupBucketSchema,
  listQueryExtSchema,
  listResultSchema,
  listSystemFieldSchema,
  listTotalSchema,
  savedViewSchema,
  toListQueryExt,
  updateSavedViewBodySchema,
} from './list-view.schemas.js';

const hours = customFieldKey('00000000-0000-4000-8000-000000000001');

describe('контракт списков #435', () => {
  it('карта системных полей покрывает весь словарь и только свою сущность', () => {
    const dictionary = new Set(listSystemFieldSchema.options);
    for (const fields of Object.values(LIST_SYSTEM_FIELDS_BY_ENTITY)) {
      for (const field of fields) expect(dictionary.has(field)).toBe(true);
    }
    expect(LIST_SYSTEM_FIELDS_BY_ENTITY.task).not.toContain('regNumber');
    expect(LIST_SYSTEM_FIELDS_BY_ENTITY.letter).not.toContain('folder');
    expect(LIST_SYSTEM_FIELDS_BY_ENTITY.folder).not.toContain('stage');
  });

  it('поле списка — системный ключ или атрибут cf.<uuid>; мусор отвергается', () => {
    expect(listFieldSchema.parse('deadline')).toBe('deadline');
    expect(listFieldSchema.parse(hours)).toBe(hours);
    expect(listFieldSchema.safeParse('cf.not-a-uuid').success).toBe(false);
    expect(listFieldSchema.safeParse('произвольная строка').success).toBe(false);
  });

  it('фильтр — конъюнкция предикатов общей выборки #635, лимит 10', () => {
    const parsed = listFilterSchema.parse([
      { kind: 'type_is', typeId: '00000000-0000-4000-8000-000000000010' },
      { kind: 'field', field: hours, op: 'gte', value: 8 },
      { kind: 'system_state', state: 'closed' },
    ]);
    expect(parsed).toHaveLength(3);
    const tooMany = Array.from({ length: LIST_VIEW_LIMITS.predicates + 1 }, () => ({
      kind: 'result_issued',
    }));
    expect(listFilterSchema.safeParse(tooMany).success).toBe(false);
  });

  it('запрос списка: сортировка/группировка/итоги с лимитами', () => {
    const q = listQueryExtSchema.parse({
      filter: [{ kind: 'field', field: hours, op: 'filled' }],
      sort: [{ field: hours, dir: 'desc' }],
      group: { field: 'assignee' },
      totals: [{ fn: 'count' }, { fn: 'sum', field: hours }],
    });
    expect(q.sort).toHaveLength(1);
    expect(q.totals).toHaveLength(2);
    expect(
      listQueryExtSchema.safeParse({
        sort: Array.from({ length: 3 }, () => ({ field: 'title', dir: 'asc' })),
      }).success,
    ).toBe(false);
    expect(listTotalSchema.safeParse({ fn: 'sum' }).success).toBe(false);
  });

  it('defaults: пустой фильтр и сортировка подставляются', () => {
    const q = listQueryExtSchema.parse({});
    expect(q.filter).toEqual([]);
    expect(q.sort).toEqual([]);
    expect(q.totals).toEqual([]);
  });

  it('сохранённый вид: уровни, рамки и настройка', () => {
    const view = savedViewSchema.parse({
      id: '00000000-0000-4000-8000-000000000100',
      name: 'Переработки',
      entity: 'task',
      scope: { kind: 'project', projectId: '00000000-0000-4000-8000-000000000200' },
      level: 'project',
      filter: [{ kind: 'type_is', typeId: '00000000-0000-4000-8000-000000000010' }],
      sort: [],
      totals: [{ fn: 'sum', field: hours }],
      columns: [{ field: hours }, { field: 'decidedBy' }],
      createdAt: '2026-11-27T00:00:00.000Z',
      createdBy: null,
    });
    expect(view.level).toBe('project');
    expect(savedViewSchema.safeParse({ ...view, level: 'все' }).success).toBe(false);
    const create = createSavedViewBodySchema.parse({
      name: 'Мой вид',
      entity: 'folder',
      scope: { kind: 'journal' },
    });
    expect(create.filter).toEqual([]);
  });

  it('группа выдачи: ключ nullable, счётчик, итоги', () => {
    const bucket = listGroupBucketSchema.parse({
      key: null,
      count: 3,
      totals: [{ fn: 'sum', value: '24' }],
    });
    expect(bucket.key).toBeNull();
  });

  it('правка вида: group null снимает группировку, пропуск ключа — «не трогать»', () => {
    const clear = updateSavedViewBodySchema.parse({ group: null });
    expect(clear.group).toBeNull();
    const keep = updateSavedViewBodySchema.parse({ name: 'v2' });
    expect(keep.group).toBeUndefined();
    expect('group' in keep).toBe(false);
    // Создание null-группу не принимает: у нового вида группировку не «снимают».
    expect(
      createSavedViewBodySchema.safeParse({
        name: 'Мой',
        entity: 'task',
        scope: { kind: 'journal' },
        group: null,
      }).success,
    ).toBe(false);
  });

  it('выгрузка CSV: тело валидно, search валидируется (1..128), статусы полны, константы русского Excel', () => {
    const body = createListExportBodySchema.parse({
      entity: 'task',
      scope: { kind: 'journal' },
      search: '  Смета  ',
      columns: [{ field: 'number' }, { field: hours }],
    });
    expect(body.columns).toHaveLength(2);
    expect(body.search).toBe('Смета');
    expect(
      createListExportBodySchema.safeParse({
        entity: 'task',
        scope: { kind: 'journal' },
        search: '   ',
        columns: [{ field: 'number' }],
      }).success,
    ).toBe(false);
    expect(
      createListExportBodySchema.safeParse({
        entity: 'task',
        scope: { kind: 'journal' },
        search: 'а'.repeat(129),
        columns: [{ field: 'number' }],
      }).success,
    ).toBe(false);
    expect(
      createListExportBodySchema.safeParse({
        entity: 'task',
        scope: { kind: 'journal' },
        columns: [],
      }).success,
    ).toBe(false);
    expect(CSV_EXPORT.bom).toBe('\uFEFF');
    expect(CSV_EXPORT.delimiter).toBe(';');
  });
});

describe('транспорт расширения в query (#435)', () => {
  it('jsonQueryParam: JSON-строка → распарсенное значение схемы', () => {
    const filter = jsonQueryParam(listFilterSchema).parse(
      JSON.stringify([{ kind: 'type_is', typeId: '00000000-0000-4000-8000-000000000010' }]),
    );
    expect(filter).toEqual([{ kind: 'type_is', typeId: '00000000-0000-4000-8000-000000000010' }]);
    expect(jsonQueryParam(listFilterSchema).safeParse('не json').success).toBe(false);
    expect(jsonQueryParam(listFilterSchema).safeParse('{"kind":"x"}').success).toBe(false);
  });

  it('hasListExt/toListQueryExt: умолчания и признак присутствия', () => {
    expect(hasListExt({})).toBe(false);
    expect(hasListExt({ totals: [] })).toBe(true);
    const ext = toListQueryExt({ sort: [{ field: 'number', dir: 'desc' }] });
    expect(ext).toEqual({ filter: [], sort: [{ field: 'number', dir: 'desc' }], totals: [] });
  });

  it('listResultSchema: группы/итоги опциональны поверх страницы', () => {
    const result = listResultSchema(listSystemFieldSchema).parse({
      items: ['number'],
      nextCursor: null,
      groups: [{ key: null, count: 1, totals: [{ fn: 'count', value: 1 }] }],
      totals: [{ fn: 'count', value: 1 }],
    });
    expect(result.groups).toHaveLength(1);
    expect(
      listResultSchema(listSystemFieldSchema).parse({ items: [], nextCursor: null }).groups,
    ).toBeUndefined();
  });

  it('listFoldersQuerySchema: рамка проекта + ext, cursor/limit как у списков', () => {
    const q = listFoldersQuerySchema.parse({
      filter: JSON.stringify([{ kind: 'system_state', state: 'active' }]),
      limit: '30',
    });
    expect(q.filter).toEqual([{ kind: 'system_state', state: 'active' }]);
    expect(q.limit).toBe(30);
    expect(listFoldersQuerySchema.parse({}).limit).toBe(50);
  });
});
