import { describe, expect, it } from 'vitest';
import type { WorkflowDocument } from '@nodus/contracts';

import { buildConnectedSchemeEdge } from './scheme-connect-helpers.js';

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
});
