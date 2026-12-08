import { describe, expect, it } from 'vitest';
import {
  transitionFormInputSchema,
  type ProjectSchemeCard,
  type ProjectSchemeDocument,
} from '@nodus/contracts';

import type { ProjectSchemeTaskRow } from '../../tasks/ports/task-origin-reader.port.js';
import type { ProjectNodeRow } from '../project-nodes.repository.js';
import { resolveActiveButtonTargetCards } from './project-scheme-buttons-desc.helpers.js';
import { collectSchemeAreaCandidates } from './project-scheme-buttons-picks.helpers.js';
import type { SchemeButtonContext } from './project-scheme-buttons.helpers.js';
import { collectMilestoneWaitingItems } from './project-scheme-milestone.helpers.js';
import { evaluateJoinAllIncoming } from './project-scheme-trigger.helpers.js';
import { groupNodesByTreeNodeId } from './scheme-graph.helpers.js';

/** Фабрика узла дерева папок типа проекта. */
const treeRow = (id: string, parentId: string | null, kindId: string) => ({
  id,
  parentId,
  kindId,
  name: id,
  mode: 'rows' as const,
  presetFields: {},
  sortOrder: 0,
});

/** Компактные фабрики узлов, задач и карточек для регрессионных тестов аудита (#377). */
const node = (id: string, parentId: string | null, treeNodeId: string, name: string) =>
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

const task = (id: string, nodeId: string | null, originCardId: string, closed = true) =>
  ({
    id,
    title: `T-${id}`,
    typeId: 'tt1',
    nodeId,
    stageId: 'st1',
    stageName: closed ? 'Готово' : 'В работе',
    stageSortOrder: 1,
    systemState: closed ? 'closed' : 'active',
    outcome: closed ? 'success' : null,
    assigneeId: 'u1',
    confidential: false,
    customFields: {},
    originCardId,
    originStepId: 'start',
    originValueKey: nodeId,
  }) as unknown as ProjectSchemeTaskRow;

const area = (id: string, treeNodeId: string) => ({
  id,
  treeNodeId,
  condition: null,
  collapsed: false,
  position: { x: 0, y: 0 },
  width: 200,
  height: 200,
});

const card = (id: string, areaId: string | null, extra: Partial<ProjectSchemeCard> = {}) =>
  ({
    id,
    areaId,
    typeId: 'tt1',
    name: id,
    title: { kind: 'literal', value: id },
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
    ...extra,
  }) as unknown as ProjectSchemeCard;

describe('Бизнес-кейсы аудита движка схемы проекта (#377)', () => {
  it('BIM joinMode=all на 1 стрелке ждёт ВСЕ дочерние папки здания и строит единый ключ', () => {
    const folderTree = [treeRow('t_bldg', null, 'kb'), treeRow('t_disc', 't_bldg', 'kd')];
    const [b1, d1, d2, d3] = [
      node('b1', null, 't_bldg', 'Блок А'),
      node('d1', 'b1', 't_disc', 'АР'),
      node('d2', 'b1', 't_disc', 'КР'),
      node('d3', 'b1', 't_disc', 'ОВ'),
    ];
    const allNodes = [b1, d1, d2, d3];
    const scheme = {
      areas: [area('a_bldg', 't_bldg'), area('a_disc', 't_disc')],
      cards: [card('c_model', 'a_disc'), card('c_clash', 'a_bldg')],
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
    const base = {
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
    expect(
      evaluateJoinAllIncoming({
        ...base,
        allTasks: [
          task('t1', 'd1', 'c_model', true),
          task('t2', 'd2', 'c_model', false),
          task('t3', 'd3', 'c_model', false),
        ],
      }).satisfied,
    ).toBe(false);
    const full = evaluateJoinAllIncoming({
      ...base,
      allTasks: [
        task('t1', 'd1', 'c_model', true),
        task('t2', 'd2', 'c_model', true),
        task('t3', 'd3', 'c_model', true),
      ],
    });
    expect(full).toMatchObject({ satisfied: true, sourceUnits: 3 });
    expect(full.sourcePairsKey).toContain('e1:d1=t1');
    expect(full.sourcePairsKey).toContain('e1:d3=t3');
  });

  it('satisfiedSignature вехи меняется при добавлении нового комплекта после возврата', () => {
    const [k1, k2] = [node('k1', null, 't_kit', 'АР1'), node('k2', null, 't_kit', 'ОВ1')];
    const scheme = {
      areas: [area('a1', 't_kit')],
      cards: [card('c1', 'a1')],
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
    const evalFor = (nodes: ProjectNodeRow[], tasks: ProjectSchemeTaskRow[]) =>
      collectMilestoneWaitingItems({
        scheme,
        incomingEdges: scheme.edges,
        allNodes: nodes,
        allTasks: tasks,
        projectValues: {},
        nodesByTreeNodeId: groupNodesByTreeNodeId(nodes),
        nodesById: new Map(nodes.map((n) => [n.id, n] as const)),
        targetStageOrder: new Map(),
        fieldIdByNumber: new Map(),
      });
    const r1 = evalFor([k1], [task('t1', 'k1', 'c1')]);
    const r2 = evalFor([k1, k2], [task('t1', 'k1', 'c1'), task('t2', 'k2', 'c1')]);
    expect(r1.waitingAll).toHaveLength(0);
    expect(r2.waitingAll).toHaveLength(0);
    expect(r1.satisfiedSignature).not.toBe(r2.satisfiedSignature);
  });

  it('collectSchemeAreaCandidates возвращает соседей своей же области внутри корпуса и исключает чужой корпус', () => {
    const [b1, b2] = [node('b1', null, 't_bldg', 'К1'), node('b2', null, 't_bldg', 'К2')];
    const [ov1, vk1, ov2] = [
      node('ov1', 'b1', 't_ios', 'ОВ1'),
      node('vk1', 'b1', 't_ios', 'ВК1'),
      node('ov2', 'b2', 't_ios', 'ОВ2'),
    ];
    const allNodes = [b1, b2, ov1, vk1, ov2];
    const adjCard = card('c_adj', 'a_ios', {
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
    });
    const scheme = {
      areas: [area('a_ios', 't_ios')],
      cards: [adjCard],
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
    const ctx = {
      project: {
        id: 'p1',
        folderTreeJson: [treeRow('t_bldg', null, 'kb'), treeRow('t_ios', 't_bldg', 'kd')],
      },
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
    } as unknown as SchemeButtonContext;
    expect(
      collectSchemeAreaCandidates(ctx, scheme.edges[0]!, adjCard).candidates.map(
        (c) => c.folder.id,
      ),
    ).toEqual(['vk1']);
  });

  it('resolveActiveButtonTargetCards проходит сквозь выключенную карточку и ужимает stepKey ≤ 64 для UUID', () => {
    const edgeUuid = '11111111-1111-4111-8111-111111111111';
    const midUuid = '22222222-2222-4222-8222-222222222222';
    const finUuid = '33333333-3333-4333-8333-333333333333';
    const scheme = {
      areas: [],
      cards: [card(midUuid, null, { enabled: false }), card(finUuid, null, { enabled: true })],
      edges: [
        {
          id: edgeUuid,
          mode: 'by_button',
          source: { kind: 'project_action', actionId: 'a1' },
          target: { kind: 'card', cardId: midUuid },
          enabled: true,
        },
        {
          id: 'e_next',
          mode: 'auto',
          source: { kind: 'card', cardId: midUuid, trigger: 'completed' },
          target: { kind: 'card', cardId: finUuid },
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
    expect(targets).toHaveLength(1);
    expect(targets[0]!.card.id).toBe(finUuid);
    expect(targets[0]!.stepKey.length).toBeLessThanOrEqual(64);
    expect(() =>
      transitionFormInputSchema.parse({ steps: { [targets[0]!.stepKey]: {} } }),
    ).not.toThrow();
  });
});
