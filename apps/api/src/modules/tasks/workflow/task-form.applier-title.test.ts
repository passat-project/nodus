import { describe, expect, it, vi } from 'vitest';
import { TaskFormApplier } from './task-form.applier.js';

describe('TaskFormApplier: пересчёт скрытого автоназвания после окна перехода (#1616)', () => {
  it('пересчитывает title и записывает fields.title при правке кастомного поля в окне перехода', async () => {
    const taskId = '11111111-1111-4111-8111-111111111111';
    const typeId = '22222222-2222-4222-8222-222222222222';
    const fieldId = '33333333-3333-4333-8333-333333333333';
    const actor = { id: 'u-1', permissions: [] };

    const baseRow = {
      id: taskId,
      number: 7,
      typeId,
      stageId: 'st-1',
      title: 'Переработка · Иванов · 15.12.2026',
      description: '',
      assigneeId: 'u-1',
      creatorId: 'u-1',
      deadline: null,
      priority: 'normal',
      projectId: null,
      nodeId: null,
      parentId: null,
      confidential: false,
      createdAt: new Date('2026-12-16T10:00:00Z'),
      customFields: { [fieldId]: '2026-12-15' },
      participants: [],
    };
    const updatedRow = { ...baseRow, customFields: { [fieldId]: '2026-12-20' } };
    const retitledRow = { ...updatedRow, title: 'Переработка · Иванов · 20.12.2026' };
    const repo = {
      findWithParticipants: vi
        .fn()
        .mockResolvedValueOnce(baseRow)
        .mockResolvedValueOnce(updatedRow)
        .mockResolvedValueOnce(retitledRow),
      updateFields: vi.fn(async () => void 0),
    };
    const writer = {
      apply: vi.fn(async () => ({
        fields: {},
        customFieldChanges: [{ fieldId, from: '2026-12-15', to: '2026-12-20' }],
        fieldsUpdated: true,
        customFields: { [fieldId]: '2026-12-20' },
      })),
    };
    const catalog = {
      findLiveStage: vi.fn(async () => ({ id: 'st-1', name: 'Разрешена' })),
      typeById: vi.fn(async () => ({
        id: typeId,
        name: 'Переработка',
        category: 'task',
        creationForm: {
          fields: [],
          chips: [],
          hideTitle: true,
          titleFormula: { kind: 'literal', value: 'Переработка · Иванов · 20.12.2026' },
        },
      })),
    };
    const titleEvaluator = {
      evaluateTitle: vi.fn(async () => 'Переработка · Иванов · 20.12.2026'),
    };

    const applier = new TaskFormApplier(
      repo as never,
      writer as never,
      { recalcOwnAfterValuesChange: vi.fn(async () => void 0) } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      { lockedFieldIds: vi.fn(async () => new Set<string>()) } as never,
      { emit: vi.fn(async () => void 0) } as never,
      {} as never,
      catalog as never,
      titleEvaluator as never,
    );

    const result = await applier.apply(
      {} as never,
      taskId,
      actor as never,
      { fields: { customFields: { [fieldId]: '2026-12-20' } } },
      { transitionId: 'tr-1' },
    );

    expect(titleEvaluator.evaluateTitle).toHaveBeenCalledOnce();
    expect(repo.updateFields).toHaveBeenLastCalledWith(expect.anything(), taskId, {
      title: 'Переработка · Иванов · 20.12.2026',
    });
    expect(result.fields.title).toEqual({
      from: 'Переработка · Иванов · 15.12.2026',
      to: 'Переработка · Иванов · 20.12.2026',
    });
  });
});
