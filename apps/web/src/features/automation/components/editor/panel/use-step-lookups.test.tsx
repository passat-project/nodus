// @vitest-environment jsdom
import { cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProcessType, WorkflowDraftDocument, WorkflowStep } from '@nodus/contracts';

const state = vi.hoisted(() => ({
  queries: [] as { queryKey: readonly unknown[] }[][],
  details: [] as unknown[],
}));

vi.mock('@tanstack/react-query', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-query')>()),
  // Чужие маршруты не грузятся: кнопки приходят из подставленных ответов.
  useQueries: (options: { queries: { queryKey: readonly unknown[] }[] }) => {
    state.queries.push(options.queries);
    return state.details.map((data) => ({ data }));
  },
}));
vi.mock('../../../../../shared/api/users-list.js', () => ({
  useUsersList: () => ({
    data: { items: [{ id: 'u1', displayName: 'Иванов', status: 'active' }] },
  }),
  useActiveUsersList: () => ({
    data: { items: [{ id: 'u1', displayName: 'Иванов', status: 'active' }] },
  }),
}));
vi.mock('../../../../../shared/custom-fields/queries.js', () => ({
  useCustomFieldDefinitions: () => ({
    data: [{ id: '00000000-0000-4000-8000-0000000000f1', name: 'Комплект', type: 'node' }],
  }),
}));
vi.mock('../../../api/automation-api.js', () => ({
  useProcessTypes: () => ({
    data: [
      { id: 'type-1', name: 'Стандартный', workflowId: 'wf-1', archivedAt: null },
      { id: 'type-2', name: 'Срочный', workflowId: 'wf-2', archivedAt: null },
      // Тип без маршрута: кнопок не бывает — запрос не уходит.
      { id: 'type-3', name: 'Без маршрута', workflowId: null, archivedAt: null },
    ],
  }),
}));
vi.mock('./use-all-task-templates.js', () => ({
  useAllTaskTemplates: () => [{ id: 'tpl-1', name: 'Поручение' }],
}));

import { useStepLookups } from './use-step-lookups.js';

/** Справочники фраз шагов (#634): имена атрибутов, типов, кнопок чужих
 *  маршрутов, статусов документа и сотрудников — одним хуком. */

const doc = {
  stages: [{ id: 'stage-1', name: 'В работе' }],
  transitions: [],
} as unknown as WorkflowDraftDocument;

const step = (raw: Record<string, unknown>): WorkflowStep => raw as unknown as WorkflowStep;

const transition = (typeId: string) =>
  step({
    kind: 'transition',
    id: `tr-${typeId}`,
    condition: null,
    target: { subject: { kind: 'subtasks' }, where: [], excludeHost: false },
    to: { kind: 'button', typeId, transitionId: `btn-${typeId}` },
    writes: [],
    comment: '',
    runTargetSteps: false,
  });

beforeEach(() => {
  state.queries = [];
  state.details = [
    { document: { transitions: [{ id: 'btn-type-1', name: 'Согласовать' }] } },
    { document: { transitions: [{ id: 'btn-type-2', name: 'Отклонить' }] } },
  ];
});
afterEach(cleanup);

describe('справочники фраз шагов (#634)', () => {
  it('имена: атрибут, тип, статус документа, сотрудник, шаблон', () => {
    const { result } = renderHook(() => useStepLookups(doc, []));

    expect(result.current.types.map((type: ProcessType) => type.id)).toEqual([
      'type-1',
      'type-2',
      'type-3',
    ]);
    expect(result.current.fieldName('cf.00000000-0000-4000-8000-0000000000f1')).toBe('Комплект');
    expect(result.current.fieldName('deadline')).toBeNull();
    expect(result.current.typeName('type-2')).toBe('Срочный');
    expect(result.current.typeName('нет-такого')).toBeNull();
    expect(result.current.stageName('stage-1')).toBe('В работе');
    expect(result.current.stageName('нет-такого')).toBeNull();
    expect(result.current.userName('u1')).toBe('Иванов');
    expect(result.current.userName('нет-такого')).toBeNull();
    expect(result.current.templateName('tpl-1')).toBe('Поручение');
    expect(result.current.templateName('нет-такого')).toBeNull();
  });

  it('кнопки чужих маршрутов: запрос на каждый тип, имена — по id кнопки', () => {
    const { result } = renderHook(() =>
      useStepLookups(doc, [
        transition('type-1'),
        // Вложенный шаг цикла: его кнопка тоже называется по имени.
        step({
          kind: 'for_each',
          id: 'fe-1',
          condition: null,
          target: { subject: { kind: 'subtasks' }, where: [], excludeHost: false },
          steps: [transition('type-2')],
        }),
      ]),
    );

    // Один запрос на тип, повтор того же типа второго запроса не делает.
    expect(state.queries[0]).toHaveLength(2);
    expect(JSON.stringify(state.queries[0]?.map((query) => query.queryKey))).toContain('wf-1');
    expect(JSON.stringify(state.queries[0]?.map((query) => query.queryKey))).toContain('wf-2');
    expect(result.current.buttonName('type-1', 'btn-type-1')).toBe('Согласовать');
    expect(result.current.buttonName('type-2', 'btn-type-2')).toBe('Отклонить');
    expect(result.current.buttonName('type-1', 'нет-такой')).toBeNull();
  });

  it('шаги без перевода по кнопке: чужие маршруты не запрашиваются', () => {
    renderHook(() =>
      useStepLookups(doc, [
        step({
          kind: 'transition',
          id: 'tr-outcome',
          condition: null,
          target: { subject: { kind: 'subtasks' }, where: [], excludeHost: false },
          to: { kind: 'outcome', outcome: 'success' },
          writes: [],
          comment: '',
          runTargetSteps: false,
        }),
      ]),
    );

    expect(state.queries[0]).toEqual([]);
  });
});
