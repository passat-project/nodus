import { ErrorCode, ui, type WorkflowDraftDocument, type WorkflowRule } from '@nodus/contracts';
import { describe, expect, it } from 'vitest';

import { ApiError } from '../../../../shared/api-client.js';
import { migrationGaps, migrationRequiredIds, publishSummary } from './publish-summary.js';

const stage = (overrides: Partial<WorkflowDraftDocument['stages'][number]> = {}) => ({
  id: 's1',
  code: null,
  name: 'В работе',
  color: 'info' as const,
  systemState: 'active' as const,
  outcome: null,
  isInitial: true,
  resultIssued: false,
  sortOrder: 0,
  ...overrides,
});

const transition = (overrides: Partial<WorkflowDraftDocument['transitions'][number]> = {}) => ({
  id: 't1',
  code: null,
  name: 'Завершить',
  fromStageId: 's1',
  toStageId: 's2',
  display: 'primary' as const,
  intent: 'action' as const,
  sortOrder: 0,
  rules: { conditions: [], validators: [], steps: [] },
  form: { enabled: false, sections: [] },
  ...overrides,
});

/** Фабрика тестового правила автоматизации. */
const rule = (id: string, overrides: Partial<WorkflowRule> = {}): WorkflowRule => ({
  id,
  name: `Правило ${id}`,
  enabled: true,
  ownerId: null,
  event: { kind: 'record_created' },
  conditions: [],
  steps: [],
  onAutomation: false,
  ...overrides,
});

/** Фабрика базового документа маршрута для сравнения в `publishSummary`. */
const doc = (overrides: Partial<WorkflowDraftDocument> = {}): WorkflowDraftDocument => ({
  stages: [stage(), stage({ id: 's2', name: 'Итог', systemState: 'closed', outcome: 'success' })],
  transitions: [transition()],
  ...overrides,
});

describe('publishSummary (#430, #1966)', () => {
  it('изменение итога/смысла кнопки видно в сводке', () => {
    const baseline = doc();
    const next = doc({
      stages: [
        stage(),
        stage({ id: 's2', name: 'Итог', systemState: 'closed', outcome: 'rejected' }),
      ],
      transitions: [transition({ intent: 'service' })],
    });
    const summary = publishSummary(baseline, next);
    expect(summary).toContain('статус изменён');
    expect(summary).toContain('кнопка изменена');
  });

  it('изменения только в правилах: добавление, правка, выключение, включение, удаление и порядок (#1966)', () => {
    const r1 = rule('r1');
    const r2 = rule('r2', { enabled: false });
    const r3 = rule('r3');
    const r4 = rule('r4');

    expect(publishSummary(doc({ rules: [] }), doc({ rules: [r1] }))).toBe('+1 правило');
    expect(publishSummary(doc({ rules: [r1] }), doc({ rules: [] }))).toBe('−1 правило');
    expect(
      publishSummary(doc({ rules: [r1] }), doc({ rules: [{ ...r1, name: 'Обновлённое' }] })),
    ).toBe('1 правило изменено');
    expect(publishSummary(doc({ rules: [r1] }), doc({ rules: [{ ...r1, enabled: false }] }))).toBe(
      '1 правило выключено',
    );
    expect(publishSummary(doc({ rules: [r2] }), doc({ rules: [{ ...r2, enabled: true }] }))).toBe(
      '1 правило включено',
    );
    expect(publishSummary(doc({ rules: [r1, r3] }), doc({ rules: [r3, r1] }))).toBe(
      ui.automation.publishRulesOrderChanged,
    );

    const combined = publishSummary(
      doc({ rules: [r1, r2, r3] }),
      doc({
        rules: [{ ...r1, enabled: false }, { ...r2, enabled: true }, r4],
      }),
    );
    expect(combined).toContain('+1 правило');
    expect(combined).toContain('−1 правило');
    expect(combined).toContain('1 правило включено');
    expect(combined).toContain('1 правило выключено');
    expect(combined).not.toBe(ui.automation.publishNothingChanged);
  });

  it('изменения действий без смены статуса отражаются в сводке (#1966)', () => {
    const action = {
      id: 'a1',
      code: null,
      name: 'Замечание',
      stageId: 's1',
      display: 'button' as const,
      sortOrder: 0,
      rules: { conditions: [], validators: [], steps: [] },
      form: { enabled: false, sections: [] },
    };
    expect(publishSummary(doc({ actions: [] }), doc({ actions: [action] }))).toBe('+1 действие');
    expect(publishSummary(doc({ actions: [action] }), doc({ actions: [] }))).toBe('−1 действие');
    expect(
      publishSummary(
        doc({ actions: [action] }),
        doc({ actions: [{ ...action, name: 'Новое замечание' }] }),
      ),
    ).toBe('1 действие изменено');
  });

  it('идентичный документ возвращает «Изменений нет»', () => {
    const baseline = doc({ rules: [rule('r1')] });
    expect(publishSummary(baseline, doc({ rules: [rule('r1')] }))).toBe(
      ui.automation.publishNothingChanged,
    );
  });
});

describe('publish-summary (W6-10)', () => {
  it('читает count и requiredMigrationIds при 0 видимых проектов', () => {
    const err = new ApiError(
      ErrorCode.WORKFLOW_MIGRATION_REQUIRED,
      'Archived stages still have tasks',
      422,
      {
        stages: [{ stageId: 's-1', count: 0 }],
        requiredMigrationIds: ['s-1'],
      },
    );
    expect(migrationGaps(err)).toEqual({ 's-1': 0 });
    expect(migrationRequiredIds(err)).toEqual(['s-1']);
  });
});
