import { describe, expect, it } from 'vitest';
import type { WorkflowTransition } from '@nodus/contracts';

import { emptyDraft } from './use-window-draft.js';
import { windowConditionLines } from './window-conditions.js';
import type { TransitionWindowContext } from './window-context.js';

/** Базовый контекст задачи с полными правами для тестов живого пересчёта условий (#1441). */
const context: TransitionWindowContext = {
  entityId: 'task-1',
  conversationId: 'conv-1',
  currentStageName: 'В работе',
  fields: {
    description: '',
    deadline: null,
    assigneeId: null,
    plannedMinutes: null,
    customFields: {},
  },
  spentMinutes: 0,
  lastResult: null,
  access: { canEdit: true, canLogTime: true, canCheck: true },
  submission: null,
  scope: 'entity',
  customFieldDefinitions: [],
  customFieldRefs: [],
};

const transition = (
  over: Partial<Pick<WorkflowTransition, 'validators' | 'blockedBy'>>,
): Pick<WorkflowTransition, 'validators' | 'blockedBy'> => ({
  validators: [],
  blockedBy: [],
  ...over,
});

describe('windowConditionLines: живой пересчёт и дедупликация (#1441)', () => {
  it('очистка существующего итога в черновике честно снимает галочку result_present', () => {
    const withLastResult: TransitionWindowContext = {
      ...context,
      lastResult: { text: 'Старый итог', messageIds: [], attachmentIds: [] },
    };
    const t = transition({ validators: [{ kind: 'result_present' }] });
    const initial = windowConditionLines({
      transition: t,
      context: withLastResult,
      draft: emptyDraft(withLastResult),
      attachmentCount: 0,
    });
    expect(initial[0]?.ok).toBe(true);

    const cleared = windowConditionLines({
      transition: t,
      context: withLastResult,
      draft: { ...emptyDraft(withLastResult), resultText: '   ' },
      attachmentCount: 0,
    });
    expect(cleared[0]?.ok).toBe(false);
  });

  it('ручная очистка предзаполненного текстового итога из чата (без файлов) снимает result_present (#2090)', () => {
    const withChatResult: TransitionWindowContext = {
      ...context,
      lastResult: { text: 'Текст из чата', messageIds: ['m1'], attachmentIds: [] },
    };
    const t = transition({ validators: [{ kind: 'result_present' }] });

    const cleared = windowConditionLines({
      transition: t,
      context: withChatResult,
      draft: { ...emptyDraft(withChatResult), resultText: '' },
      attachmentCount: 0,
      resultTextEdited: true,
    });
    expect(cleared[0]?.ok).toBe(false);

    // Если при очищенном тексте остался файл итога — условие выполнено.
    const withFile = windowConditionLines({
      transition: t,
      context: withChatResult,
      draft: { ...emptyDraft(withChatResult), resultText: '' },
      attachmentCount: 1,
      resultTextEdited: true,
    });
    expect(withFile[0]?.ok).toBe(true);
  });

  it('пересчитывает missingFields по черновику и не склеивает два records-валидатора с разными title', () => {
    const t = transition({
      validators: [
        { kind: 'fields_required', fields: ['description', 'deadline'] },
        {
          kind: 'records',
          title: 'Акт подписан',
          query: { subject: { kind: 'subtasks' }, where: [], quantifier: 'all' },
        },
        {
          kind: 'records',
          title: 'Смета согласована',
          query: { subject: { kind: 'subtasks' }, where: [], quantifier: 'all' },
        },
      ],
      blockedBy: [
        { kind: 'fields_required', fields: ['description', 'deadline'] },
        { kind: 'records', title: 'Смета согласована', totalCount: 1 },
      ],
    });
    const draft = {
      ...emptyDraft(context),
      fields: { ...context.fields, description: 'Готово' },
    };
    const lines = windowConditionLines({ transition: t, context, draft, attachmentCount: 0 });
    expect(lines[0]?.missingFields).toEqual(['deadline']);
    expect(lines[0]?.ok).toBe(false);
    expect(lines[1]?.ok).toBe(true);
    expect(lines[1]?.reason).toBeUndefined();
    expect(lines[2]?.ok).toBe(false);
    expect(lines[2]?.reason?.title).toBe('Смета согласована');
  });
});
