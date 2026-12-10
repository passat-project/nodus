import { Permission, type AuthUser, type NodeKind } from '@nodus/contracts';
import { describe, expect, it, vi } from 'vitest';

import { FolderIndicatorHydratorService } from './folder-indicator-hydrator.service.js';

const PUBLIC_TYPE = '00000000-0000-4000-8000-000000000600';
const RESTRICTED_TYPE = '00000000-0000-4000-8000-000000000601';
const CLOSED_TYPE = '00000000-0000-4000-8000-000000000609';
const CLOSED_STAGE = '00000000-0000-4000-8000-000000000610';
const UNKNOWN_STAGE = '00000000-0000-4000-8000-000000000611';

const IND_MIXED = '00000000-0000-4000-8000-000000000602';
const IND_WHERE = '00000000-0000-4000-8000-000000000603';
const IND_MATCH = '00000000-0000-4000-8000-000000000604';
const IND_PUBLIC = '00000000-0000-4000-8000-000000000605';
const IND_STAGE = '00000000-0000-4000-8000-000000000612';
const IND_UNKNOWN_STAGE = '00000000-0000-4000-8000-000000000613';

/** Фабрика тестового пользователя с указанным набором прав. */
function makeUser(permissions: Permission[]): AuthUser {
  return {
    id: 'user-1',
    email: 'u@example.com',
    displayName: 'Иван',
    permissions,
  };
}

/** Базовый вид папки с заданным списком показателей `folder_tasks`. */
function makeKind(id: string, indicators: unknown[]): NodeKind {
  return {
    id,
    name: `Вид ${id}`,
    icon: 'folder',
    color: 'neutral',
    form: { fields: [] },
    titleFormula: null,
    indicators,
    actions: [],
    isSystem: false,
    sortOrder: 0,
    archivedAt: null,
  } as unknown as NodeKind;
}

describe('FolderIndicatorHydratorService — права на типы задач (#469)', () => {
  it('скрывает показатели со ссылками на restricted/закрытые типы (mixed, where, match, stage_is, коллизия id и fail-closed)', async () => {
    const kindPrimary = makeKind('kind-1', [
      {
        id: IND_MIXED,
        kind: 'summary',
        name: 'Смешанная сводка',
        source: { kind: 'folder_tasks', typeIds: [PUBLIC_TYPE, RESTRICTED_TYPE] },
        where: [],
        aggregate: { fn: 'count' },
      },
      {
        id: IND_WHERE,
        kind: 'summary',
        name: 'Фильтр по закрытому типу',
        source: { kind: 'folder_tasks', typeIds: [] },
        where: [{ kind: 'type_is', typeId: CLOSED_TYPE }],
        aggregate: { fn: 'count' },
      },
      {
        id: IND_MATCH,
        kind: 'summary',
        name: 'Доля закрытого типа',
        source: { kind: 'folder_tasks', typeIds: [] },
        where: [],
        aggregate: { fn: 'ratio', match: [{ kind: 'type_in', typeIds: [RESTRICTED_TYPE] }] },
      },
      {
        id: IND_PUBLIC,
        kind: 'summary',
        name: 'Открытая сводка',
        source: { kind: 'folder_tasks', typeIds: [PUBLIC_TYPE] },
        where: [],
        aggregate: { fn: 'count' },
      },
    ]);

    // Второй вид с тем же `IND_MIXED` (например после copy), но с публичным типом:
    // коллизия id не должна снимать маскировку первого вида!
    const kindCollision = makeKind('kind-2', [
      {
        id: IND_MIXED,
        kind: 'summary',
        name: 'Клон с тем же id',
        source: { kind: 'folder_tasks', typeIds: [PUBLIC_TYPE] },
        where: [],
        aggregate: { fn: 'count' },
      },
      {
        id: IND_STAGE,
        kind: 'summary',
        name: 'По стадии закрытого типа',
        source: { kind: 'folder_tasks', typeIds: [] },
        where: [{ kind: 'stage_is', stageId: CLOSED_STAGE }],
        aggregate: { fn: 'count' },
      },
      {
        id: IND_UNKNOWN_STAGE,
        kind: 'summary',
        name: 'По неизвестной стадии',
        source: { kind: 'folder_tasks', typeIds: [] },
        where: [{ kind: 'stage_is', stageId: UNKNOWN_STAGE }],
        aggregate: { fn: 'count' },
      },
    ]);

    const svc = new FolderIndicatorHydratorService(
      {
        stagesByIds: vi.fn(async () => []),
        isTypeVisibleFor: vi.fn(async (tid: string) => tid !== CLOSED_TYPE),
        taskVisibilityScope: vi.fn(async () => ({
          restrictedTypeIds: [RESTRICTED_TYPE],
          fullAccessTypeIds: [],
        })),
        taskTypeIdsByStageIds: vi.fn(
          async () => new Map([[CLOSED_STAGE, [PUBLIC_TYPE, CLOSED_TYPE]]]),
        ),
      } as never,
      { findRefs: vi.fn(async () => []) } as never,
    );

    const hidden = await svc.hiddenIndicatorIds(makeUser([]), [kindPrimary, kindCollision]);
    expect(hidden.has(IND_MIXED)).toBe(true);
    expect(hidden.has(IND_WHERE)).toBe(true);
    expect(hidden.has(IND_MATCH)).toBe(true);
    expect(hidden.has(IND_STAGE)).toBe(true);
    expect(hidden.has(IND_UNKNOWN_STAGE)).toBe(true);
    expect(hidden.has(IND_PUBLIC)).toBe(false);

    // Fail-closed: без `taskVisibilityScope` скрываются все показатели со ссылками на типы задач.
    const partialCatalogSvc = new FolderIndicatorHydratorService(
      {
        stagesByIds: vi.fn(async () => []),
        isTypeVisibleFor: vi.fn(async () => true),
      } as never,
      { findRefs: vi.fn(async () => []) } as never,
    );
    const hiddenPartial = await partialCatalogSvc.hiddenIndicatorIds(makeUser([]), [
      kindPrimary,
      kindCollision,
    ]);
    expect(hiddenPartial.has(IND_PUBLIC)).toBe(true);
    expect(hiddenPartial.has(IND_STAGE)).toBe(true);

    const hiddenAdmin = await svc.hiddenIndicatorIds(makeUser([Permission.WORKFLOW_MANAGE]), [
      kindPrimary,
      kindCollision,
    ]);
    expect(hiddenAdmin.size).toBe(0);
  });
});
