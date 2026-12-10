import { describe, expect, it } from 'vitest';
import type { ProjectSchemeDocument, WorkflowDocument } from '@nodus/contracts';

import {
  buildConnectedSchemeEdge,
  canToggleMilestoneAutoForTransition,
  patchSchemeEdgeLayout,
  reconnectSchemeEdge,
  remapSchemeTempWorkflowIds,
} from './scheme-connect-helpers.js';

const STAGE_PREP = '51000000-0000-4000-8100-000000000001';
const STAGE_DESIGN = '51000000-0000-4000-8100-000000000002';
const STAGE_EXP = '51000000-0000-4000-8100-000000000003';
const TR_TO_EXP = '51000000-0000-4000-8200-000000000002';

const WORKFLOW = {
  stages: [
    {
      id: STAGE_PREP,
      name: 'Подготовка',
      color: 'neutral',
      systemState: 'waiting',
      isInitial: true,
    },
    {
      id: STAGE_DESIGN,
      name: 'Проектирование',
      color: 'info',
      systemState: 'active',
      isInitial: false,
    },
    { id: STAGE_EXP, name: 'Экспертиза', color: 'info', systemState: 'active', isInitial: false },
  ],
  transitions: [
    {
      id: TR_TO_EXP,
      name: 'На экспертизу',
      fromStageId: STAGE_DESIGN,
      toStageId: STAGE_EXP,
    },
  ],
} as unknown as WorkflowDocument;

/** Юнит-тесты связывания статусов и карточек работ на одном едином холсте схемы (ADR-0065 п. 4). */
describe('buildConnectedSchemeEdge', () => {
  it('создаёт авто-связь между двумя карточками работ', () => {
    const res = buildConnectedSchemeEdge('card:c1', 'card:c2', WORKFLOW);
    expect(res && 'edge' in res ? res.edge : null).toMatchObject({
      mode: 'auto',
      source: { kind: 'card', cardId: 'c1', trigger: 'completed' },
      target: { kind: 'card', cardId: 'c2' },
    });
  });

  it('создаёт связь от статуса проекта к карточке работы (триггер входа в статус)', () => {
    const res = buildConnectedSchemeEdge(STAGE_DESIGN, 'card:c1', WORKFLOW);
    expect(res && 'edge' in res ? res.edge : null).toMatchObject({
      mode: 'auto',
      source: { kind: 'project_stage', stageId: STAGE_DESIGN },
      target: { kind: 'card', cardId: 'c1' },
    });
  });

  it('создаёт связь-веху от карточки работы к статусу проекта через его входящий переход', () => {
    const res = buildConnectedSchemeEdge('card:c1', STAGE_EXP, WORKFLOW);
    expect(res && 'edge' in res ? res.edge : null).toMatchObject({
      mode: 'auto',
      source: { kind: 'card', cardId: 'c1', trigger: 'completed' },
      target: { kind: 'project_transition', transitionId: TR_TO_EXP },
    });
  });

  it('возвращает подсказку no_incoming_transition, если в целевой статус ещё не проведён переход', () => {
    expect(buildConnectedSchemeEdge('card:c1', STAGE_PREP, WORKFLOW)).toEqual({
      reason: 'no_incoming_transition',
    });
  });

  it('remapSchemeTempWorkflowIds подставляет реальные UUID вместо временных new:* в связях и вехах', () => {
    const scheme = {
      areas: [],
      cards: [],
      edges: [
        {
          id: 'e1',
          mode: 'auto' as const,
          source: { kind: 'project_stage' as const, stageId: 'new:st-1' },
          target: { kind: 'card' as const, cardId: 'c1' },
          enabled: true,
        },
        {
          id: 'e2',
          mode: 'auto' as const,
          source: { kind: 'card' as const, cardId: 'c1', trigger: 'completed' as const },
          target: { kind: 'project_transition' as const, transitionId: 'new:tr-1' },
          enabled: true,
        },
      ],
      milestones: [{ transitionId: 'new:tr-1', autoApply: true }],
    } as unknown as ProjectSchemeDocument;

    const remapped = remapSchemeTempWorkflowIds(scheme, {
      stages: { 'new:st-1': STAGE_DESIGN },
      transitions: { 'new:tr-1': TR_TO_EXP },
      actions: {},
    });
    expect(remapped.edges[0]!.source).toEqual({ kind: 'project_stage', stageId: STAGE_DESIGN });
    expect(remapped.edges[1]!.target).toEqual({
      kind: 'project_transition',
      transitionId: TR_TO_EXP,
    });
    expect(remapped.milestones).toEqual([{ transitionId: TR_TO_EXP, autoApply: true }]);
  });

  it('canToggleMilestoneAutoForTransition блокирует автовеху на защищённом переходе без WORKFLOW_MANAGE', () => {
    const guardedWf = {
      stages: [{ id: STAGE_EXP, name: 'Экспертиза', systemState: 'closed', resultIssued: true }],
      transitions: [
        {
          id: TR_TO_EXP,
          toStageId: STAGE_EXP,
          form: { enabled: false, sections: [] },
          rules: { conditions: [], validators: [], steps: [] },
        },
      ],
    } as unknown as WorkflowDocument;
    const emptyScheme = {
      areas: [],
      cards: [],
      edges: [],
      milestones: [],
    } as unknown as ProjectSchemeDocument;
    expect(
      canToggleMilestoneAutoForTransition({
        transitionId: TR_TO_EXP,
        workflow: guardedWf,
        scheme: emptyScheme,
        canManageWorkflow: false,
      }),
    ).toBe(false);
    expect(
      canToggleMilestoneAutoForTransition({
        transitionId: TR_TO_EXP,
        workflow: guardedWf,
        scheme: emptyScheme,
        canManageWorkflow: true,
      }),
    ).toBe(true);
  });

  it('сохраняет выбранные порты статусов при подключении, переподключает конец и сохраняет labelT/bend', () => {
    const fromStage = buildConnectedSchemeEdge(STAGE_DESIGN, 'card:c1', WORKFLOW, 'b1', 'in');
    expect(fromStage && 'edge' in fromStage ? fromStage.edge.sourceHandle : null).toBe('b1');

    const toStage = buildConnectedSchemeEdge('card:c1', STAGE_EXP, WORKFLOW, 'stage:st-1', 'r2');
    expect(toStage && 'edge' in toStage ? toStage.edge : null).toMatchObject({
      source: { kind: 'card', cardId: 'c1', trigger: 'stage_reached', stageId: 'st-1' },
      target: { kind: 'project_transition', transitionId: TR_TO_EXP },
      targetHandle: 'r2',
    });

    const baseScheme = {
      areas: [],
      cards: [],
      edges: [toStage && 'edge' in toStage ? toStage.edge : null].filter(Boolean),
      milestones: [],
    } as unknown as ProjectSchemeDocument;
    const edgeId = baseScheme.edges[0]!.id;

    // Переподключение конца на другой порт того же статуса обновляет `targetHandle` и сохраняет `stage_reached`.
    const reconnected = reconnectSchemeEdge({
      scheme: baseScheme,
      edgeId,
      source: 'card:c1',
      target: STAGE_EXP,
      sourceHandle: 'out',
      targetHandle: 'b3',
      workflow: WORKFLOW,
    });
    expect(
      reconnected && 'scheme' in reconnected ? reconnected.scheme.edges[0] : null,
    ).toMatchObject({
      source: { kind: 'card', cardId: 'c1', trigger: 'stage_reached', stageId: 'st-1' },
      targetHandle: 'b3',
    });

    const moved = patchSchemeEdgeLayout(baseScheme, edgeId, { labelT: 0.75, shift: 40 });
    expect(moved.edges[0]).toMatchObject({ labelT: 0.75, shift: 40 });
    const reset = patchSchemeEdgeLayout(moved, edgeId, { shift: null });
    expect(reset.edges[0]?.shift).toBeUndefined();
  });

  it('переподключает конец связи свёрнутой области (area:*) на верхний порт статуса t2, сохраняя trigger', () => {
    const scheme = {
      areas: [],
      cards: [],
      edges: [
        {
          id: 'e_exp',
          mode: 'auto',
          source: { kind: 'card', cardId: 'c1', trigger: 'stage_at_least', stageId: 'st-print' },
          target: { kind: 'project_transition', transitionId: TR_TO_EXP },
          targetHandle: 'b1',
          enabled: true,
        },
        {
          id: 'e_start',
          mode: 'auto',
          source: { kind: 'project_stage', stageId: STAGE_DESIGN },
          target: { kind: 'card', cardId: 'c1' },
          sourceHandle: 'b1',
          enabled: true,
        },
      ],
      milestones: [],
    } as unknown as ProjectSchemeDocument;

    const toTop = reconnectSchemeEdge({
      scheme,
      edgeId: 'e_exp',
      source: 'area:a1',
      target: STAGE_EXP,
      sourceHandle: 'out',
      targetHandle: 't2',
      workflow: WORKFLOW,
    });
    expect(toTop && 'scheme' in toTop ? toTop.scheme.edges[0] : null).toMatchObject({
      source: { kind: 'card', cardId: 'c1', trigger: 'stage_at_least', stageId: 'st-print' },
      target: { kind: 'project_transition', transitionId: TR_TO_EXP },
      targetHandle: 't2',
    });

    const fromTop = reconnectSchemeEdge({
      scheme,
      edgeId: 'e_start',
      source: STAGE_DESIGN,
      target: 'area:a1',
      sourceHandle: 't2',
      targetHandle: 'in',
      workflow: WORKFLOW,
    });
    expect(fromTop && 'scheme' in fromTop ? fromTop.scheme.edges[1] : null).toMatchObject({
      source: { kind: 'project_stage', stageId: STAGE_DESIGN },
      target: { kind: 'card', cardId: 'c1' },
      sourceHandle: 't2',
    });
  });

  it('patchSchemeEdgeLayout сохраняет и сбрасывает waypoints вместе с shift/offset (#1378)', () => {
    const scheme = {
      version: 1,
      areas: [],
      cards: [],
      edges: [
        {
          id: 'e1',
          mode: 'auto',
          source: { kind: 'card', cardId: 'c1', trigger: 'completed' },
          target: { kind: 'card', cardId: 'c2' },
          enabled: true,
          shift: 20,
          offset: 40,
        },
      ],
      milestones: [],
    } as unknown as ProjectSchemeDocument;

    const withWp = patchSchemeEdgeLayout(scheme, 'e1', {
      waypoints: [
        { x: 110.4, y: 12.6 },
        { x: 110.4, y: 88.2 },
      ],
    });
    expect(withWp.edges[0]?.waypoints).toEqual([
      { x: 110, y: 13 },
      { x: 110, y: 88 },
    ]);

    const cleared = patchSchemeEdgeLayout(withWp, 'e1', { waypoints: null });
    expect(cleared.edges[0]?.waypoints).toBeUndefined();
    expect(cleared.edges[0]?.shift).toBeUndefined();
    expect(cleared.edges[0]?.offset).toBeUndefined();

    // Переключение режима отображения связи (`bezier` ↔ `orthogonal`, #1389).
    const curved = patchSchemeEdgeLayout(cleared, 'e1', { curve: 'bezier' });
    expect(curved.edges[0]?.curve).toBe('bezier');
    const backToOrtho = patchSchemeEdgeLayout(curved, 'e1', { curve: 'orthogonal' });
    expect(backToOrtho.edges[0]?.curve).toBeUndefined();
  });
});
