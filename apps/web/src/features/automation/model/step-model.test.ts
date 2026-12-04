import { describe, expect, it } from 'vitest';
import type {
  CatalogStep,
  CatalogStepKind,
  WorkflowDraftTransition,
  WorkflowStep,
} from '@nodus/contracts';
import { CATALOG_STEP_KINDS, STEP_LIMITS, workflowStepSchema } from '@nodus/contracts';

import {
  addCatalogStep,
  canAddStep,
  catalogStepsOf,
  moveCatalogStep,
  newCatalogStep,
  removeCatalogStepAt,
  updateCatalogStepAt,
} from './step-model.js';

type Rules = WorkflowDraftTransition['rules'];

const rules = (steps: WorkflowStep[]): Rules => ({ conditions: [], validators: [], steps });

/** «До смены статуса»: ветвление и номер — впереди, порядка у них нет. */
const beforeSteps = (): WorkflowStep[] => [
  { kind: 'route_if', id: 'r1', when: 'approver_is_actor', toStageId: 's2' },
  { kind: 'assign_number', id: 'n1' },
];

const catalog = (kind: CatalogStepKind = 'set_fields'): CatalogStep => newCatalogStep(kind, 'task');

describe('модель шагов кнопки (#634): один список rules.steps', () => {
  it('addCatalogStep ставит шаг после «до смены статуса» и не трогает их', () => {
    const step = catalog('notify');
    const next = addCatalogStep(rules(beforeSteps()), step);

    expect(next.steps.slice(0, 2)).toEqual(beforeSteps());
    expect(next.steps[2]).toBe(step);
    expect(catalogStepsOf(next)).toEqual([step]);
  });

  it('updateCatalogStepAt правит шаг каталога по его порядковому номеру', () => {
    const [first, second] = [catalog('set_fields'), catalog('post_message')];
    const replacement = catalog('notify');
    const next = updateCatalogStepAt(rules([...beforeSteps(), first, second]), 0, replacement);

    expect(next.steps.slice(0, 2)).toEqual(beforeSteps());
    expect(catalogStepsOf(next)).toEqual([replacement, second]);
  });

  it('removeCatalogStepAt убирает только шаг каталога; «до смены статуса» на месте', () => {
    const [first, second] = [catalog('set_fields'), catalog('notify')];
    const next = removeCatalogStepAt(rules([...beforeSteps(), first, second]), 0);

    expect(next.steps).toEqual([...beforeSteps(), second]);
  });

  it('moveCatalogStep меняет порядок только шагов каталога', () => {
    const [first, second, third] = [
      catalog('set_fields'),
      catalog('notify'),
      catalog('post_message'),
    ];
    const next = moveCatalogStep(rules([...beforeSteps(), first, second, third]), 0, 2);

    expect(next.steps.slice(0, 2)).toEqual(beforeSteps());
    expect(catalogStepsOf(next)).toEqual([second, third, first]);
  });

  it('лимит шагов: двадцатый добавляется, двадцать первый — нет', () => {
    const full = rules([
      ...beforeSteps(),
      ...Array.from({ length: STEP_LIMITS.steps - 2 }, () => catalog('set_fields')),
    ]);
    expect(canAddStep(full)).toBe(false);
    expect(addCatalogStep(full, catalog('notify'))).toBe(full);

    const almost = rules([
      ...beforeSteps(),
      ...Array.from({ length: STEP_LIMITS.steps - 3 }, () => catalog('set_fields')),
    ]);
    expect(canAddStep(almost)).toBe(true);
    expect(addCatalogStep(almost, catalog('notify')).steps).toHaveLength(STEP_LIMITS.steps);
  });

  it('заготовка каждого вида проходит схему шага', () => {
    for (const kind of CATALOG_STEP_KINDS) {
      const parsed = workflowStepSchema.safeParse(newCatalogStep(kind, 'task'));
      expect(parsed.success, kind).toBe(true);
    }
  });

  it('заготовки письма тоже проходят схему', () => {
    for (const kind of CATALOG_STEP_KINDS) {
      const parsed = workflowStepSchema.safeParse(newCatalogStep(kind, 'letter'));
      expect(parsed.success, `letter:${kind}`).toBe(true);
    }
  });
});
