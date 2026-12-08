import { describe, expect, it } from 'vitest';

import {
  checkProjectScheme,
  type ProjectSchemeProblem,
  type ProjectSchemeValidationFacts,
} from './project-scheme-check.js';
import { projectSchemeDocumentSchema } from './project-scheme.schemas.js';
import { updateProjectInstanceSchemeBodySchema } from './project-scheme-api.schemas.js';

describe('project-scheme auto-cycles and instance update validation (#38)', () => {
  it('ловит цикл через авто-вехи статусов (S1 → S2 → S1) и требует baseVersion при workflow', () => {
    const S1 = '11111111-1111-4111-8111-111111111111';
    const S2 = '22222222-2222-4222-8222-222222222222';
    const TR1 = '33333333-3333-4333-8333-333333333333';
    const TR2 = '44444444-4444-4444-8444-444444444444';
    const T1 = '55555555-5555-4555-8555-555555555555';
    const facts: ProjectSchemeValidationFacts = {
      folderTree: null,
      roles: [],
      projectStages: [
        { id: S1, isInitial: true },
        { id: S2, isInitial: false },
      ],
      projectTransitions: [
        { id: TR1, fromStageId: S1, toStageId: S2 },
        { id: TR2, fromStageId: S2, toStageId: S1 },
      ],
      taskTypes: new Map([
        [
          T1,
          {
            id: T1,
            allowedInProjectType: true,
            folderKindId: null,
            stageIds: new Set(),
            transitionIds: new Set(),
            actionIds: new Set(),
          },
        ],
      ]),
      activeFieldIds: new Set(),
    };
    const cyclic = projectSchemeDocumentSchema.parse({
      areas: [],
      cards: [
        {
          id: 'c1',
          areaId: null,
          typeId: T1,
          name: 'Работа',
          title: { kind: 'literal', value: 'Работа' },
          assignee: { kind: 'project_role', role: 'manager' },
          position: { x: 0, y: 0 },
        },
      ],
      edges: [
        {
          id: 'e1',
          mode: 'auto',
          source: { kind: 'card', cardId: 'c1', trigger: 'completed' },
          target: { kind: 'project_transition', transitionId: TR1 },
        },
        {
          id: 'e2',
          mode: 'auto',
          source: { kind: 'card', cardId: 'c1', trigger: 'completed' },
          target: { kind: 'project_transition', transitionId: TR2 },
        },
      ],
      milestones: [
        { transitionId: TR1, autoApply: true },
        { transitionId: TR2, autoApply: true },
      ],
    });
    expect(
      checkProjectScheme(cyclic, facts).some(
        (p: ProjectSchemeProblem) => p.code === 'auto_edge_cycle',
      ),
    ).toBe(true);

    expect(
      updateProjectInstanceSchemeBodySchema.safeParse({
        reason: 'Обновление маршрута без версии',
        workflow: { stages: [], transitions: [], actions: [], rules: [], layout: {} },
        scheme: { areas: [], cards: [], edges: [], milestones: [] },
      }).success,
    ).toBe(false);
  });

  it('ловит цикл авто-вех с глобальным переходом (`fromStageId: null`)', () => {
    const S1 = '11111111-1111-4111-8111-111111111111';
    const S2 = '22222222-2222-4222-8222-222222222222';
    const TR1 = '33333333-3333-4333-8333-333333333333';
    const TR2 = '44444444-4444-4444-8444-444444444444';
    const T1 = '55555555-5555-4555-8555-555555555555';
    const facts: ProjectSchemeValidationFacts = {
      folderTree: null,
      roles: [],
      projectStages: [
        { id: S1, isInitial: true },
        { id: S2, isInitial: false },
      ],
      projectTransitions: [
        { id: TR1, fromStageId: null, toStageId: S2 },
        { id: TR2, fromStageId: null, toStageId: S1 },
      ],
      taskTypes: new Map([
        [
          T1,
          {
            id: T1,
            allowedInProjectType: true,
            folderKindId: null,
            stageIds: new Set(),
            transitionIds: new Set(),
            actionIds: new Set(),
          },
        ],
      ]),
      activeFieldIds: new Set(),
    };
    const cyclic = projectSchemeDocumentSchema.parse({
      areas: [],
      cards: [
        {
          id: 'c1',
          areaId: null,
          typeId: T1,
          name: 'Работа',
          title: { kind: 'literal', value: 'Работа' },
          assignee: { kind: 'project_role', role: 'manager' },
          position: { x: 0, y: 0 },
        },
      ],
      edges: [
        {
          id: 'e1',
          mode: 'auto',
          source: { kind: 'card', cardId: 'c1', trigger: 'completed' },
          target: { kind: 'project_transition', transitionId: TR1 },
        },
        {
          id: 'e2',
          mode: 'auto',
          source: { kind: 'card', cardId: 'c1', trigger: 'completed' },
          target: { kind: 'project_transition', transitionId: TR2 },
        },
      ],
      milestones: [
        { transitionId: TR1, autoApply: true },
        { transitionId: TR2, autoApply: true },
      ],
    });
    expect(
      checkProjectScheme(cyclic, facts).some(
        (p: ProjectSchemeProblem) => p.code === 'auto_edge_cycle',
      ),
    ).toBe(true);
  });
});
