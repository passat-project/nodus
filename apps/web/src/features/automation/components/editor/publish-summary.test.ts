import { ErrorCode, type WorkflowDraftDocument } from '@nodus/contracts';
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

describe('publishSummary (#430)', () => {
  it('изменение итога/смысла кнопки видно в сводке', () => {
    const baseline: WorkflowDraftDocument = {
      stages: [
        stage(),
        stage({ id: 's2', name: 'Итог', systemState: 'closed', outcome: 'success' }),
      ],
      transitions: [transition()],
    };
    const next: WorkflowDraftDocument = {
      stages: [
        stage(),
        stage({ id: 's2', name: 'Итог', systemState: 'closed', outcome: 'rejected' }),
      ],
      transitions: [transition({ intent: 'service' })],
    };
    const summary = publishSummary(baseline, next);
    expect(summary).toContain('статус изменён');
    expect(summary).toContain('кнопка изменена');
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
