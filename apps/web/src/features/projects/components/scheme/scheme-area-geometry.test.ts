import { describe, expect, it } from 'vitest';
import type { FolderTreeNode, ProcessType, ProjectSchemeDocument } from '@nodus/contracts';

import { moveFolderTreeNodeRelative } from '../folder-tree/folder-tree-utils.js';
import {
  applyCardPositionWithAreaFit,
  computeAreaEnvelope,
  deleteSchemeAreas,
  estimateCardHeight,
  findFreeRootCardPosition,
  moveCardToArea,
  resolveCardDragDropAreaId,
} from './scheme-area-geometry.js';
import { buildConnectedSchemeEdge } from './scheme-connect-helpers.js';
import {
  applySchemeElementsDelete,
  resolveSchemeDoubleClick,
  shouldExitAreaEditing,
} from './scheme-editor-handlers.js';
import { defaultCardForType } from './scheme-graph-helpers.js';

const card = (id: string, areaId: string | null, x = 24, y = 60) => ({
  ...defaultCardForType({
    areaId,
    taskType: { id: 'tt-1', name: 'Разработка' } as ProcessType,
    existingCount: 0,
  }),
  id,
  position: { x, y },
});

const baseScheme = (): ProjectSchemeDocument => ({
  areas: [
    {
      id: 'a1',
      treeNodeId: 'tn-1',
      condition: null,
      collapsed: false,
      position: { x: 100, y: 100 },
      width: 288,
      height: 180,
    },
  ],
  cards: [card('c1', 'a1', 24, 60), card('c2', 'a1', 24, 180)],
  edges: [
    {
      id: 'e1',
      mode: 'by_button',
      source: { kind: 'folder_action', areaId: 'a1', actionId: 'act-1' },
      target: { kind: 'card', cardId: 'c1' },
      enabled: true,
    },
  ],
  milestones: [],
});

describe('scheme-area-geometry и UX-хелперы холста и дерева', () => {
  it('computeAreaEnvelope и applyCardPositionWithAreaFit обтекают карточки (Dynamo auto-fit)', () => {
    const scheme = baseScheme();
    const envCollapsed = computeAreaEnvelope({
      area: scheme.areas[0]!,
      cards: scheme.cards,
      stageCountByTypeId: new Map([['tt-1', 4]]),
      expandedCardIds: new Set(),
    });
    const envExpanded = computeAreaEnvelope({
      area: scheme.areas[0]!,
      cards: scheme.cards,
      stageCountByTypeId: new Map([['tt-1', 4]]),
      expandedCardIds: new Set(['c2']),
    });
    expect(envExpanded.height).toBeGreaterThan(envCollapsed.height);
    expect(estimateCardHeight(4, true)).toBeGreaterThan(estimateCardHeight(4, false));

    // Сдвигаем c1 правее и ниже: область расширяется по ширине, сдвига не происходит.
    const expanded = applyCardPositionWithAreaFit(scheme, 'c1', { x: 320, y: 60 });
    expect(expanded.areas[0]!.width).toBeGreaterThanOrEqual(320 + 240 + 24);
    expect(expanded.areas[0]!.position).toEqual({ x: 100, y: 100 });

    // Сдвигаем c1 левее отступа: origin области сдвигается влево, c2 компенсируется.
    const shifted = applyCardPositionWithAreaFit(scheme, 'c1', { x: -26, y: 60 });
    expect(shifted.areas[0]!.position.x).toBe(50);
    expect(shifted.cards[0]!.position.x).toBe(24);
    expect(shifted.cards[1]!.position.x).toBe(74);
  });

  it('deleteSchemeAreas переносит карточки на уровень проекта и уважает protectedAreaIds', () => {
    const scheme = baseScheme();
    const blocked = deleteSchemeAreas(scheme, new Set(['a1']), new Set(['a1']));
    expect(blocked.areas).toHaveLength(1);

    const deleted = deleteSchemeAreas(scheme, new Set(['a1']));
    expect(deleted.areas).toHaveLength(0);
    expect(deleted.cards[0]!.areaId).toBeNull();
    expect(deleted.cards[0]!.position).toEqual({ x: 124, y: 160 });
    expect(deleted.edges).toHaveLength(0);
  });

  it('buildConnectedSchemeEdge привязывает связь к статусу при протягивании от порта stage:<id>', () => {
    const res = buildConnectedSchemeEdge('card:c1', 'card:c2', null, 'stage:st-42');
    expect(res && 'edge' in res ? res.edge.source : null).toEqual({
      kind: 'card',
      cardId: 'c1',
      trigger: 'stage_reached',
      stageId: 'st-42',
    });
  });

  it('resolveSchemeDoubleClick, shouldExitAreaEditing и applySchemeElementsDelete отрабатывают редактирование группы', () => {
    const scheme = baseScheme();
    expect(
      resolveSchemeDoubleClick({
        nodeId: 'area:a1',
        scheme,
        editingAreaId: null,
        readOnly: false,
        canManageWorkflow: true,
      }),
    ).toEqual({ kind: 'toggle_area', areaId: 'a1' });
    expect(
      resolveSchemeDoubleClick({
        nodeId: 'card:c1',
        scheme,
        editingAreaId: 'a1',
        readOnly: false,
        canManageWorkflow: true,
      }),
    ).toEqual({ kind: 'open_task_type', typeId: 'tt-1' });
    expect(shouldExitAreaEditing(scheme, 'a1', { kind: 'card', id: 'c1' })).toBe(false);
    expect(shouldExitAreaEditing(scheme, 'a1', null)).toBe(true);

    const afterDel = applySchemeElementsDelete({
      scheme,
      removedNodes: [{ id: 'area:a1' } as never],
      removedEdges: [],
      protectedAreaIds: new Set(),
      firedCardIds: [],
      firedEdgeIds: [],
    });
    expect(afterDel?.areas).toHaveLength(0);
  });

  it('moveFolderTreeNodeRelative вкладывает внутрь и переставляет порядок before/after', () => {
    const tree: FolderTreeNode[] = [
      {
        id: 'n1',
        parentId: null,
        kindId: 'k1',
        name: 'Направление',
        mode: 'always',
        presetFields: {},
        sortOrder: 0,
      },
      {
        id: 'n2',
        parentId: null,
        kindId: 'k2',
        name: 'Пусковой',
        mode: 'rows',
        presetFields: {},
        sortOrder: 1,
      },
      {
        id: 'n3',
        parentId: null,
        kindId: 'k3',
        name: 'Стадия',
        mode: 'checkbox',
        presetFields: {},
        sortOrder: 2,
      },
    ];
    const inside = moveFolderTreeNodeRelative(tree, 'n2', 'n1', 'inside');
    expect(inside.find((n) => n.id === 'n2')?.parentId).toBe('n1');

    const before = moveFolderTreeNodeRelative(tree, 'n3', 'n1', 'before');
    expect(before.find((n) => n.id === 'n3')?.sortOrder).toBe(0);
    expect(before.find((n) => n.id === 'n1')?.sortOrder).toBe(1);
  });

  it('DnD и moveCardToArea переносят карточку в папку и из папки, уважая lockedReparent (#1377)', () => {
    const scheme: ProjectSchemeDocument = {
      ...baseScheme(),
      cards: [card('c1', 'a1', 24, 60), card('c_free', null, 500, 100)],
    };

    // 1. Затаскиваем свободную карточку внутрь раскрытой области a1 (100..388, 100..280).
    expect(
      resolveCardDragDropAreaId({
        scheme,
        drag: { id: 'card:c_free', position: { x: 140, y: 140 } },
      }),
    ).toBe('a1');
    const movedIn = applyCardPositionWithAreaFit(scheme, 'c_free', { x: 140, y: 140 });
    expect(movedIn.cards.find((c) => c.id === 'c_free')?.areaId).toBe('a1');

    // 2. Вытаскиваем карточку c1 из папки a1 далеко вправо (центр за пределами рамки + 24px).
    const detached = applyCardPositionWithAreaFit(movedIn, 'c1', { x: 500, y: 60 });
    const c1Out = detached.cards.find((c) => c.id === 'c1')!;
    expect(c1Out.areaId).toBeNull();
    expect(c1Out.position.x).toBeGreaterThanOrEqual(500);

    // 3. При lockedReparent (сработавшая карточка) репарентинг заблокирован.
    const locked = applyCardPositionWithAreaFit(
      scheme,
      'c1',
      { x: 500, y: 60 },
      { lockedReparent: true },
    );
    expect(locked.cards.find((c) => c.id === 'c1')?.areaId).toBe('a1');
    expect(
      resolveCardDragDropAreaId({
        scheme,
        drag: { id: 'card:c_free', position: { x: 140, y: 140 } },
        firedCardIds: new Set(['c_free']),
      }),
    ).toBeNull();

    // 4. Явный перенос moveCardToArea (ПКМ / инспектор): наружу и обратно в папку.
    const outExplicit = moveCardToArea(scheme, 'c1', null);
    expect(outExplicit.cards.find((c) => c.id === 'c1')?.areaId).toBeNull();
    const backIn = moveCardToArea(outExplicit, 'c1', 'a1');
    expect(backIn.cards.find((c) => c.id === 'c1')?.areaId).toBe('a1');

    // 5. Позиция новой свободной карточки не накладывается поверх существующей папки a1.
    const freePos = findFreeRootCardPosition(scheme);
    expect(freePos.y > 100 + 180 || freePos.x > 100 + 288).toBe(true);
  });

  it('вынос карточки после расширения папки влево/вверх полностью возвращает границы к оставшейся карточке (#1377)', () => {
    const scheme: ProjectSchemeDocument = {
      ...baseScheme(),
      cards: [card('c1', 'a1', 24, 60), card('c2', null, 500, 100)],
    };
    // 1. Вносим c2 в папку a1 и смещаем её левее и выше c1 — папка расширяется влево/вверх.
    const entered = moveCardToArea(scheme, 'c2', 'a1', { absPosition: { x: 20, y: 40 } });
    const expandedArea = entered.areas[0]!;
    expect(expandedArea.position.x).toBeLessThan(100);
    expect(expandedArea.width).toBeGreaterThan(288);

    // 2. Выносим c2 обратно наружу: папка обязана вернуть точные координаты и ширину под оставшуюся c1!
    const afterDetach = moveCardToArea(entered, 'c2', null, { absPosition: { x: 600, y: 200 } });
    const shrunkArea = afterDetach.areas[0]!;
    const remainingC1 = afterDetach.cards.find((c) => c.id === 'c1')!;
    expect(shrunkArea.position).toEqual({ x: 100, y: 100 });
    expect(shrunkArea.width).toBe(288);
    expect(remainingC1.position).toEqual({ x: 24, y: 60 });
  });
});
