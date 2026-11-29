import { describe, expect, it } from 'vitest';
import type { WorkflowDraftDocument, WorkflowRule } from '@nodus/contracts';
import { RULE_LIMITS } from '@nodus/contracts';

import { addRule, moveRule, newRule, patchRule, removeRule } from './route-doc-rules.js';

/** Документ маршрута: правила — единственный раздел, нужный операциям. */
const docOf = (rules: WorkflowRule[] = []): WorkflowDraftDocument => ({
  stages: [],
  transitions: [],
  rules,
});

const ruleOf = (id: string, patch: Partial<WorkflowRule> = {}): WorkflowRule => ({
  ...newRule(id, `Правило ${id}`),
  ...patch,
});

describe('правила процесса в документе маршрута (#448)', () => {
  it('addRule дописывает правило в конец и возвращает его id; умолчания — новые', () => {
    const doc = docOf([ruleOf('r1')]);
    const result = addRule(doc, 'Новое правило')!;

    expect(result).not.toBeNull();
    expect(result.doc.rules?.map((rule) => rule.id)).toEqual(['r1', result.id]);
    expect(result.doc.rules?.[1]).toMatchObject({
      name: 'Новое правило',
      enabled: true,
      ownerId: null,
      event: { kind: 'record_created' },
      conditions: [],
      steps: [],
      onAutomation: false,
    });
    // Операция чистая: исходный документ не тронут.
    expect(doc.rules).toHaveLength(1);
  });

  it('addRule на пределе 30 правил отказывает (null) — документ не меняется', () => {
    const full = docOf(
      Array.from({ length: RULE_LIMITS.rules }, (_, index) => ruleOf(`r${index + 1}`)),
    );

    expect(addRule(full, 'Новое правило')).toBeNull();
  });

  it('patchRule меняет только выбранное правило', () => {
    const doc = docOf([ruleOf('r1'), ruleOf('r2')]);
    const next = patchRule(doc, 'r2', { name: 'Смета согласована', enabled: false });

    expect(next.rules?.[0]).toEqual(doc.rules?.[0]);
    expect(next.rules?.[1]).toMatchObject({ id: 'r2', name: 'Смета согласована', enabled: false });
    expect(doc.rules?.[1]?.name).toBe('Правило r2');
  });

  it('removeRule убирает одно правило, соседние и порядок целы', () => {
    const doc = docOf([ruleOf('r1'), ruleOf('r2'), ruleOf('r3')]);
    const next = removeRule(doc, 'r2');

    expect(next.rules?.map((rule) => rule.id)).toEqual(['r1', 'r3']);
  });

  it('moveRule переносит правило на место цели: порядок = порядок выполнения', () => {
    const doc = docOf([ruleOf('r1'), ruleOf('r2'), ruleOf('r3')]);

    expect(moveRule(doc, 'r1', 2).rules?.map((rule) => rule.id)).toEqual(['r2', 'r3', 'r1']);
    expect(moveRule(doc, 'r3', 0).rules?.map((rule) => rule.id)).toEqual(['r3', 'r1', 'r2']);
  });

  it('moveRule без цели ничего не меняет: тот же документ (нет шага истории)', () => {
    const doc = docOf([ruleOf('r1'), ruleOf('r2')]);

    // Тот же индекс, за пределами списка, неизвестное правило.
    expect(moveRule(doc, 'r1', 0)).toBe(doc);
    expect(moveRule(doc, 'r1', 5)).toBe(doc);
    expect(moveRule(doc, 'нет-такого', 0)).toBe(doc);
  });
});

describe('загрузка документа с правилами (#448)', () => {
  it('опубликованные правила попадают в рабочую копию', async () => {
    const { loadedState } = await import('./route-doc-load.js');
    const rule = newRule('00000000-0000-4000-8000-000000000001', 'Правило');
    const state = loadedState({
      id: 'wf-rules-load',
      version: 3,
      typeIds: [],
      publishedAt: null,
      publishedBy: null,
      stageEntityCounts: {},
      document: { stages: [], transitions: [], actions: [], rules: [rule] },
    } as never);
    expect(state.document.rules).toEqual([rule]);
    expect(state.dirty).toBe(false);
  });
});
