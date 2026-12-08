import { describe, expect, it, vi } from 'vitest';
import type { ProjectSchemeDocument } from '@nodus/contracts';

import type { ProjectSchemeTaskRow } from '../../tasks/ports/task-origin-reader.port.js';
import type { ProjectNodeRow } from '../project-nodes.repository.js';
import { resolveActiveButtonTargetCards } from './project-scheme-buttons-desc.helpers.js';
import { collectSchemeAreaCandidates } from './project-scheme-buttons-picks.helpers.js';
import type { SchemeButtonContext } from './project-scheme-buttons.helpers.js';
import { ProjectNodeDeletedProjectSchemeHandler } from './project-scheme.handlers.js';
import { collectMilestoneWaitingItems } from './project-scheme-milestone.helpers.js';
import { evaluateJoinAllIncoming } from './project-scheme-trigger.helpers.js';
import { groupNodesByTreeNodeId } from './scheme-graph.helpers.js';

/**
 * Регрессионные unit-тесты на бизнес-кейсы ночного аудита (#377):
 * 1) BIM `joinMode: 'all'` на 1 входящей стрелке из дочерней области с 3 папками;
 * 2) Детерминированная `satisfiedSignature` вехи (повторное срабатывание после возврата);
 * 3) Соседи внутри своей области папок (`ОВ1 → ВК1` внутри корпуса, без другого корпуса);
 * 4) Прозрачность выключенных карточек в связях `by_button`;
 * 5) Обработчик удаления папки `ProjectNodeDeletedProjectSchemeHandler`.
 */

const makeNode = (
  id: string,
  parentId: string | null,
  treeNodeId: string,
  name: string,
): ProjectNodeRow =>
  ({
    id,
    projectId: 'p1',
    parentId,
    kindId: 'k1',
    treeNodeId,
    name,
    code: null,
    sortOrder: 0,
    customFields: {},
  }) as unknown as ProjectNodeRow;

const makeTask = (
  id: string,
  nodeId: string | null,
  originCardId: string,
  systemState: 'open' | 'active' | 'closed' = 'closed',
): ProjectSchemeTaskRow =>
  ({
    id,
    title: `T-${id}`,
    typeId: 'tt1',
    nodeId,
    stageId: 'st1',
    stageName: systemState === 'closed' ? 'Готово' : 'В работе',
    stageSortOrder: 1,
    systemState,
    outcome: systemState === 'closed' ? 'success' : null,
    assigneeId: 'u1',
    confidential: false,
    customFields: {},
    originCardId,
    originStepId: 'start',
    originValueKey: nodeId,
  }) as unknown as ProjectSchemeTaskRow;

describe('Бизнес-кейсы аудита движка схемы проекта (#377)', () => {
  it('BIM joinMode=all на 1 стрелке ждёт ВСЕ дочерние папки здания и строит единый ключ', () => {
    const folderTree = [
      {
        id: 't_bldg',
        parentId: null,
        kindId: 'kb',
        name: 'Здание',
        mode: 'rows' as const,
        presetFields: {},
        sortOrder: 0,
      },
      {
        id: 't_disc',
        parentId: 't_bldg',
        kindId: 'kd',
        name: 'Раздел',
        mode: 'rows' as const,
        presetFields: {},
        sortOrder: 0,
      },
    ];
    const b1 = makeNode('b1', null, 't_bldg', 'Блок А');
    const d1 = makeNode('d1', 'b1', 't_disc', 'АР');
    const d2 = makeNode('d2', 'b1', 't_disc', 'КР');
    const d3 = makeNode('d3', 'b1', 't_disc', 'ОВ');
    const allNodes = [b1, d1, d2, d3];
    const scheme = {
      areas: [
        {
          id: 'a_bldg',
          treeNodeId: 't_bldg',
          condition: null,
          collapsed: false,
          position: { x: 0, y: 0 },
          width: 200,
          height: 200,
        },
        {
          id: 'a_disc',
          treeNodeId: 't_disc',
          condition: null,
          collapsed: false,
          position: { x: 0, y: 0 },
          width: 200,
          height: 200,
        },
      ],
      cards: [
        {
          id: 'c_model',
          areaId: 'a_disc',
          typeId: 'tt1',
          name: 'Модель',
          title: { kind: 'literal', value: 'M' },
          description: null,
          fields: [],
          deadline: { kind: 'none' },
          assignee: { kind: 'ask' },
          createdBy: 'scheme',
          quantity: { kind: 'single' },
          place: 'area_folder',
          joinMode: 'all',
          condition: null,
          enabled: true,
          portsCollapsed: true,
          position: { x: 0, y: 0 },
        },
        {
          id: 'c_clash',
          areaId: 'a_bldg',
          typeId: 'tt1',
          name: 'Коллизии',
          title: { kind: 'literal', value: 'C' },
          description: null,
          fields: [],
          deadline: { kind: 'none' },
          assignee: { kind: 'ask' },
          createdBy: 'scheme',
          quantity: { kind: 'single' },
          place: 'area_folder',
          joinMode: 'all',
          condition: null,
          enabled: true,
          portsCollapsed: true,
          position: { x: 0, y: 0 },
        },
      ],
      edges: [
        {
          id: 'e1',
          mode: 'auto',
          source: { kind: 'card', cardId: 'c_model', trigger: 'completed' },
          target: { kind: 'card', cardId: 'c_clash' },
          enabled: true,
        },
      ],
      milestones: [],
    } as unknown as ProjectSchemeDocument;

    const baseParams = {
      scheme,
      card: scheme.cards[1]!,
      targetFolder: b1,
      folderTree,
      allNodes,
      nodesById: new Map(allNodes.map((n) => [n.id, n] as const)),
      stageOrderMap: new Map(),
      projectValues: {},
      nodesByTreeNodeId: groupNodesByTreeNodeId(allNodes),
      projectStageId: 'ps1',
    };

    // Готов только 1 из 3 разделов — проверка коллизий не должна срабатывать.
    const partial = evaluateJoinAllIncoming({
      ...baseParams,
      allTasks: [
        makeTask('t1', 'd1', 'c_model', 'closed'),
        makeTask('t2', 'd2', 'c_model', 'active'),
        makeTask('t3', 'd3', 'c_model', 'active'),
      ],
    });
    expect(partial.satisfied).toBe(false);

    // Готовы все 3 раздела — satisfied=true, sourceUnits=3, детерминированный ключ.
    const full = evaluateJoinAllIncoming({
      ...baseParams,
      allTasks: [
        makeTask('t1', 'd1', 'c_model', 'closed'),
        makeTask('t2', 'd2', 'c_model', 'closed'),
        makeTask('t3', 'd3', 'c_model', 'closed'),
      ],
    });
    expect(full.satisfied).toBe(true);
    expect(full.sourceUnits).toBe(3);
    expect(full.sourcePairsKey).toContain('e1:d1=t1');
    expect(full.sourcePairsKey).toContain('e1:d3=t3');
  });

  it('satisfiedSignature вехи меняется при добавлении нового комплекта после возврата', () => {
    const k1 = makeNode('k1', null, 't_kit', 'АР1');
    const k2 = makeNode('k2', null, 't_kit', 'ОВ1');
    const scheme = {
      areas: [
        {
          id: 'a1',
          treeNodeId: 't_kit',
          condition: null,
          collapsed: false,
          position: { x: 0, y: 0 },
          width: 200,
          height: 200,
        },
      ],
      cards: [
        {
          id: 'c1',
          areaId: 'a1',
          typeId: 'tt1',
          name: 'К',
          title: { kind: 'literal', value: 'К' },
          description: null,
          fields: [],
          deadline: { kind: 'none' },
          assignee: { kind: 'ask' },
          createdBy: 'scheme',
          quantity: { kind: 'single' },
          place: 'area_folder',
          joinMode: 'all',
          condition: null,
          enabled: true,
          portsCollapsed: true,
          position: { x: 0, y: 0 },
        },
      ],
      edges: [
        {
          id: 'em',
          mode: 'auto',
          source: { kind: 'card', cardId: 'c1', trigger: 'completed' },
          target: { kind: 'project_transition', transitionId: 'tr1' },
          enabled: true,
        },
      ],
      milestones: [{ transitionId: 'tr1', autoApply: true }],
    } as unknown as ProjectSchemeDocument;

    const r1 = collectMilestoneWaitingItems({
      scheme,
      incomingEdges: scheme.edges,
      allNodes: [k1],
      allTasks: [makeTask('t1', 'k1', 'c1', 'closed')],
      projectValues: {},
      nodesByTreeNodeId: groupNodesByTreeNodeId([k1]),
      nodesById: new Map([[k1.id, k1]]),
      targetStageOrder: new Map(),
      fieldIdByNumber: new Map(),
    });
    const r2 = collectMilestoneWaitingItems({
      scheme,
      incomingEdges: scheme.edges,
      allNodes: [k1, k2],
      allTasks: [makeTask('t1', 'k1', 'c1', 'closed'), makeTask('t2', 'k2', 'c1', 'closed')],
      projectValues: {},
      nodesByTreeNodeId: groupNodesByTreeNodeId([k1, k2]),
      nodesById: new Map([
        [k1.id, k1],
        [k2.id, k2],
      ]),
      targetStageOrder: new Map(),
      fieldIdByNumber: new Map(),
    });
    expect(r1.waitingAll).toHaveLength(0);
    expect(r2.waitingAll).toHaveLength(0);
    expect(r1.satisfiedSignature).not.toBe(r2.satisfiedSignature);
  });

  it('collectSchemeAreaCandidates возвращает соседей своей же области внутри корпуса и исключает чужой корпус', () => {
    const b1 = makeNode('b1', null, 't_bldg', 'Корпус 1');
    const b2 = makeNode('b2', null, 't_bldg', 'Корпус 2');
    const ov1 = makeNode('ov1', 'b1', 't_ios', 'ОВ1');
    const vk1 = makeNode('vk1', 'b1', 't_ios', 'ВК1');
    const ov2 = makeNode('ov2', 'b2', 't_ios', 'ОВ2');
    const allNodes = [b1, b2, ov1, vk1, ov2];
    const scheme = {
      areas: [
        {
          id: 'a_ios',
          treeNodeId: 't_ios',
          condition: null,
          collapsed: false,
          position: { x: 0, y: 0 },
          width: 200,
          height: 200,
        },
      ],
      cards: [
        {
          id: 'c_adj',
          areaId: 'a_ios',
          typeId: 'tt1',
          name: 'Задание',
          title: { kind: 'literal', value: 'З' },
          description: null,
          fields: [],
          deadline: { kind: 'none' },
          assignee: { kind: 'ask' },
          createdBy: 'scheme',
          quantity: {
            kind: 'per_pick',
            source: 'scheme_areas',
            areaIds: ['a_ios'],
            defaultAreaIds: [],
            reusePreviousOnRepeat: false,
            untilClosed: false,
            assignToPicked: true,
          },
          place: 'source_subtask',
          joinMode: 'each',
          condition: null,
          enabled: true,
          portsCollapsed: true,
          position: { x: 0, y: 0 },
        },
      ],
      edges: [
        {
          id: 'e_btn',
          mode: 'by_button',
          source: { kind: 'card', cardId: 'c_ios', trigger: 'action', actionId: 'act1' },
          target: { kind: 'card', cardId: 'c_adj' },
          enabled: true,
        },
      ],
      milestones: [],
    } as unknown as ProjectSchemeDocument;

    const ctx: SchemeButtonContext = {
      project: {
        id: 'p1',
        folderTreeJson: [
          {
            id: 't_bldg',
            parentId: null,
            kindId: 'kb',
            name: 'Зд',
            mode: 'rows',
            presetFields: {},
            sortOrder: 0,
          },
          {
            id: 't_ios',
            parentId: 't_bldg',
            kindId: 'kd',
            name: 'ИОС',
            mode: 'rows',
            presetFields: {},
            sortOrder: 0,
          },
        ],
      } as never,
      scheme,
      allNodes,
      allTasks: [],
      nodesById: new Map(allNodes.map((n) => [n.id, n] as const)),
      nodesByTreeNodeId: groupNodesByTreeNodeId(allNodes),
      projectValues: {},
      sourceFolder: ov1,
      sourceTask: null,
      matchingEdges: scheme.edges,
      fieldIdByNumber: new Map(),
      optionLabels: new Map(),
    };
    const { candidates } = collectSchemeAreaCandidates(ctx, scheme.edges[0]!, scheme.cards[0]!);
    expect(candidates.map((c) => c.folder.id)).toEqual(['vk1']);
  });

  it('resolveActiveButtonTargetCards проходит сквозь выключенную промежуточную карточку (прозрачность)', () => {
    const scheme = {
      areas: [],
      cards: [
        {
          id: 'c_mid',
          areaId: null,
          typeId: 'tt1',
          name: 'Off',
          title: { kind: 'literal', value: 'Off' },
          description: null,
          fields: [],
          deadline: { kind: 'none' },
          assignee: { kind: 'ask' },
          createdBy: 'scheme',
          quantity: { kind: 'single' },
          place: 'area_folder',
          joinMode: 'all',
          condition: null,
          enabled: false,
          portsCollapsed: true,
          position: { x: 0, y: 0 },
        },
        {
          id: 'c_fin',
          areaId: null,
          typeId: 'tt1',
          name: 'On',
          title: { kind: 'literal', value: 'On' },
          description: null,
          fields: [],
          deadline: { kind: 'none' },
          assignee: { kind: 'ask' },
          createdBy: 'scheme',
          quantity: { kind: 'single' },
          place: 'area_folder',
          joinMode: 'all',
          condition: null,
          enabled: true,
          portsCollapsed: true,
          position: { x: 0, y: 0 },
        },
      ],
      edges: [
        {
          id: 'e_btn',
          mode: 'by_button',
          source: { kind: 'project_action', actionId: 'a1' },
          target: { kind: 'card', cardId: 'c_mid' },
          enabled: true,
        },
        {
          id: 'e_next',
          mode: 'auto',
          source: { kind: 'card', cardId: 'c_mid', trigger: 'completed' },
          target: { kind: 'card', cardId: 'c_fin' },
          enabled: true,
        },
      ],
      milestones: [],
    } as unknown as ProjectSchemeDocument;
    const ctx = {
      scheme,
      projectValues: {},
      nodesByTreeNodeId: new Map(),
      fieldIdByNumber: new Map(),
    } as unknown as SchemeButtonContext;
    const targets = resolveActiveButtonTargetCards(ctx, scheme.edges[0]!, 'scheme_edge:');
    expect(targets.map((t) => ({ id: t.card.id, stepKey: t.stepKey }))).toEqual([
      { id: 'c_fin', stepKey: 'scheme_edge:e_btn:c_fin' },
    ]);
  });

  it('ProjectNodeDeletedProjectSchemeHandler вызывает onProjectNodeDeleted при удалении папки', async () => {
    const triggers = { onProjectNodeDeleted: vi.fn().mockResolvedValue(undefined) };
    const handler = new ProjectNodeDeletedProjectSchemeHandler(triggers as never);
    await handler.handle({ payload: { projectId: 'p-123' } } as never);
    expect(triggers.onProjectNodeDeleted).toHaveBeenCalledWith({ projectId: 'p-123' });
  });
});
