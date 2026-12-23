// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import type { WorkflowDraftDocument } from '@nodus/contracts';
import { workflowDocumentSchema } from '@nodus/contracts';

import { setCurrentUserId } from '../../../shared/lib/current-user-id.js';
import {
  clearDraft,
  draftKey,
  persistDraft,
  readDraft,
  readStaleDraft,
} from './route-draft-storage.js';

/** Минимальный валидный документ маршрута для проверки изоляции черновиков (#1331). */
const DOC_A: WorkflowDraftDocument = {
  stages: [
    {
      id: '00000000-0000-4000-8000-000000000001',
      code: 'new',
      name: 'Черновик A',
      color: 'neutral',
      systemState: 'backlog',
      outcome: null,
      resultIssued: false,
      isInitial: true,
      sortOrder: 0,
    },
  ],
  transitions: [],
};

afterEach(() => {
  localStorage.clear();
  setCurrentUserId(null);
});

describe('draftKey — черновик маршрута на пользователя (#1331)', () => {
  it('разным пользователям — разные ключи, без сессии — anonymous', () => {
    setCurrentUserId('u1');
    const first = draftKey('wf-1');
    setCurrentUserId('u2');
    const second = draftKey('wf-1');
    setCurrentUserId(null);
    const anonymous = draftKey('wf-1');
    expect(first).toBe('nodus-workflow-draft-v2:u1:wf-1');
    expect(second).toBe('nodus-workflow-draft-v2:u2:wf-1');
    expect(anonymous).toBe('nodus-workflow-draft-v2:anonymous:wf-1');
  });

  it('изолирует persistDraft / readDraft / readStaleDraft / clearDraft между пользователями', () => {
    // Прежний глобальный ключ v2 без userId больше не подхватывается.
    localStorage.setItem(
      'nodus-workflow-draft-v2:wf-1',
      JSON.stringify({ document: DOC_A, baseVersion: 3, savedAt: '2026-12-08T10:00:00Z' }),
    );

    setCurrentUserId('u1');
    expect(readDraft('wf-1', 3)).toBeNull();
    persistDraft('wf-1', DOC_A, 3);
    expect(readDraft('wf-1', 3)?.document.stages[0]?.name).toBe('Черновик A');

    // Другой пользователь не видит ни актуальный, ни устаревший черновик u1,
    // и его clearDraft не затирает черновик u1.
    setCurrentUserId('u2');
    expect(readDraft('wf-1', 3)).toBeNull();
    expect(readStaleDraft('wf-1', 4)).toBeNull();
    clearDraft('wf-1');

    // При возврате u1 его черновик на месте.
    setCurrentUserId('u1');
    expect(readDraft('wf-1', 3)?.document.stages[0]?.name).toBe('Черновик A');
    expect(readStaleDraft('wf-1', 4)).not.toBeNull();
  });

  it('сохраняет и восстанавливает черновик с пустым title в проверках records/formula (строгая схема отклоняет)', () => {
    setCurrentUserId('u1');
    const draftDoc: WorkflowDraftDocument = {
      ...DOC_A,
      transitions: [
        {
          id: '00000000-0000-4000-8000-000000000011',
          code: null,
          name: 'Готово',
          fromStageId: DOC_A.stages[0]!.id,
          toStageId: DOC_A.stages[0]!.id,
          display: 'primary',
          intent: 'action',
          sortOrder: 0,
          rules: {
            conditions: [],
            validators: [
              {
                kind: 'records',
                title: '',
                query: { subject: { kind: 'self' }, where: [], quantifier: 'all' },
                override: { mode: 'default', extraUserIds: [] },
              },
            ],
            steps: [],
          },
          form: { enabled: false, sections: [] },
        },
      ],
      actions: [
        {
          id: '00000000-0000-4000-8000-000000000022',
          code: null,
          name: 'Проверить',
          stageId: null,
          display: 'button',
          sortOrder: 0,
          rules: {
            conditions: [],
            validators: [
              {
                kind: 'formula',
                title: '',
                formula: { kind: 'literal', value: true },
                override: { mode: 'default', extraUserIds: [] },
              },
            ],
            steps: [],
          },
          form: { enabled: false, sections: [] },
        },
      ],
    };

    persistDraft('wf-draft-title', draftDoc, 2);
    const restored = readDraft('wf-draft-title', 2);
    expect(restored).not.toBeNull();
    expect(restored?.document.transitions[0]?.rules.validators[0]).toMatchObject({
      kind: 'records',
      title: '',
    });
    expect(restored?.document.actions?.[0]?.rules.validators[0]).toMatchObject({
      kind: 'formula',
      title: '',
    });
    // Граница публикации по-прежнему требует непустую подпись.
    expect(workflowDocumentSchema.safeParse(draftDoc).success).toBe(false);
  });
});
