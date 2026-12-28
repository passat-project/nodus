import { describe, expect, it } from 'vitest';
import type { WorkflowDocument } from '@nodus/contracts';

import { quickCreateStageIdsOf } from './quick-create-stages.js';

/** Создаёт стадию тестового маршрута с минимальными полями. */
function stage(
  id: string,
  name: string,
  systemState: WorkflowDocument['stages'][number]['systemState'],
  isInitial = false,
): WorkflowDocument['stages'][number] {
  return {
    id,
    code: id,
    name,
    color: 'neutral',
    systemState,
    outcome: systemState === 'closed' ? 'success' : null,
    resultIssued: false,
    isInitial,
    sortOrder: 0,
  };
}

/** Создаёт переход тестового маршрута с настраиваемой формой, гейтами и коллективным нажатием. */
function transition(
  id: string,
  fromStageId: string | null,
  toStageId: string,
  overrides: Partial<WorkflowDocument['transitions'][number]> = {},
): WorkflowDocument['transitions'][number] {
  return {
    id,
    code: id,
    name: id,
    fromStageId,
    toStageId,
    display: 'primary',
    intent: 'action',
    sortOrder: 0,
    rules: { conditions: [], validators: [], steps: [] },
    form: { enabled: false, sections: [] },
    press: null,
    ...overrides,
  };
}

describe('quickCreateStageIdsOf (#1969)', () => {
  it('возвращает null, пока документ маршрута не загружен', () => {
    expect(quickCreateStageIdsOf(undefined)).toBeNull();
  });

  it('для стандартного маршрута разрешает только стартовую «Ожидает» и прямо достижимую «В работе»', () => {
    const doc: WorkflowDocument = {
      stages: [
        stage('s-new', 'Ожидает', 'backlog', true),
        stage('s-work', 'В работе', 'active'),
        stage('s-paused', 'Приостановлена', 'paused'),
        stage('s-postponed', 'Отложена', 'paused'),
        stage('s-review', 'На утверждении', 'done'),
        stage('s-done', 'Завершена', 'closed'),
        stage('s-cancel', 'Отменена', 'closed'),
      ],
      transitions: [
        transition('t-start', 's-new', 's-work'),
        transition('t-pause', 's-work', 's-paused', {
          form: {
            enabled: true,
            sections: [{ kind: 'comment', label: 'Причина', required: true }],
          },
        }),
        transition('t-postpone', 's-paused', 's-postponed'),
        transition('t-complete', 's-work', 's-review'),
        transition('t-cancel', null, 's-cancel', {
          form: {
            enabled: true,
            sections: [{ kind: 'comment', label: 'Причина', required: true }],
          },
        }),
      ],
    };

    const allowed = quickCreateStageIdsOf(doc);
    expect(allowed ? [...allowed] : []).toEqual(['s-new', 's-work']);
  });

  it('исключает переходы из стартовой стадии с обязательным окном, коллективным нажатием и невыполнимыми гейтами', () => {
    const doc: WorkflowDocument = {
      stages: [
        stage('s-new', 'Ожидает', 'backlog', true),
        stage('s-req-comment', 'Нужна причина', 'active'),
        stage('s-press', 'Голосование', 'done'),
        stage('s-result', 'Нужен итог', 'done'),
        stage('s-any-open', 'Из любого статуса', 'paused'),
        stage('s-any-closed', 'Закрыта сразу', 'closed'),
      ],
      transitions: [
        transition('t-comment', 's-new', 's-req-comment', {
          form: {
            enabled: true,
            sections: [{ kind: 'comment', label: 'Причина', required: true }],
          },
        }),
        transition('t-press', 's-new', 's-press', {
          press: {
            order: 'parallel',
            excludeAuthor: false,
            quorum: { kind: 'all' },
            sources: [{ kind: 'role', roles: ['assignee'] }],
          },
        }),
        transition('t-result', 's-new', 's-result', {
          rules: { conditions: [], validators: [{ kind: 'result_present' }], steps: [] },
        }),
        transition('t-any-open', null, 's-any-open'),
        transition('t-any-closed', null, 's-any-closed'),
      ],
    };

    const allowed = quickCreateStageIdsOf(doc);
    expect(allowed ? [...allowed] : []).toEqual(['s-new', 's-any-open']);
  });
});
