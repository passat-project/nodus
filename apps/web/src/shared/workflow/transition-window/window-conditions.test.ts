import { describe, expect, it } from 'vitest';
import type { EffectiveSection, WorkflowTransition } from '@nodus/contracts';

import { buildExecuteBody } from './build-execute-body.js';
import { emptyDraft } from './use-window-draft.js';
import { timeSectionIssue, windowCanSubmit, windowConditionLines } from './window-conditions.js';
import type { TransitionWindowContext } from './window-context.js';

const context: TransitionWindowContext = {
  entityId: 't1',
  conversationId: 'c1',
  currentStageName: 'В работе',
  fields: {
    description: '',
    deadline: null,
    assigneeId: 'bob',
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

const transition = (patch: Partial<WorkflowTransition>): WorkflowTransition => ({
  id: 't',
  name: 'Завершить',
  toStageId: 's2',
  toStageName: 'Завершена',
  toStageState: 'closed',
  toStageOutcome: 'success',
  toStageColor: 'info',
  toStageOrder: 1,
  display: 'primary',
  intent: 'action',
  blockedBy: [],
  canOverride: false,
  form: null,
  validators: [],
  ...patch,
});

const section = (...items: EffectiveSection[]) => items;

describe('живые условия окна (#380)', () => {
  it('поля: дозаполнение в окне снимает гейт', () => {
    const t = transition({
      validators: [{ kind: 'fields_required', fields: ['deadline', 'description'] }],
      blockedBy: [{ kind: 'fields_required', fields: ['deadline', 'description'] }],
    });
    const empty = windowConditionLines({
      transition: t,
      context,
      draft: emptyDraft(context),
      attachmentCount: 0,
    });
    expect(empty[0]?.ok).toBe(false);
    const filled = windowConditionLines({
      transition: t,
      context,
      draft: {
        ...emptyDraft(context),
        fields: {
          description: 'Описание',
          deadline: '2026-10-30T10:00:00.000Z',
          assigneeId: 'bob',
          plannedMinutes: null,
          customFields: {},
        },
      },
      attachmentCount: 0,
    });
    expect(filled[0]?.ok).toBe(true);
  });

  it('файлы итога: считается Σ вложений; подзадачи неисправимы', () => {
    const t = transition({
      validators: [{ kind: 'result_files', min: 2 }, { kind: 'no_open_subtasks' }],
      blockedBy: [
        { kind: 'result_files', count: 1, min: 2 },
        { kind: 'no_open_subtasks', count: 1 },
      ],
    });
    const lines = windowConditionLines({
      transition: t,
      context,
      draft: emptyDraft(context),
      attachmentCount: 1,
    });
    expect(lines[0]).toMatchObject({ ok: false, fixable: true });
    expect(lines[1]).toMatchObject({ ok: false, fixable: false });
  });

  it('главная кнопка: обязательная причина держит отправку', () => {
    const sections = section({ kind: 'comment', label: 'Причина', required: true, origin: 'form' });
    const base = emptyDraft(context);
    expect(windowCanSubmit({ sections, lines: [], draft: base })).toBe(false);
    expect(
      windowCanSubmit({
        sections,
        lines: [],
        draft: { ...base, comment: 'Причина' },
      }),
    ).toBe(true);
  });

  it('гейт result_present засчитывает привязанное сообщение чата (паритет с сервером, #2090)', () => {
    const withChatResult: TransitionWindowContext = {
      ...context,
      lastResult: { text: '', messageIds: ['m1'], attachmentIds: [] },
    };
    const lines = windowConditionLines({
      transition: transition({ validators: [{ kind: 'result_present' }] }),
      context: withChatResult,
      draft: emptyDraft(withChatResult),
      attachmentCount: 0,
    });
    expect(lines[0]).toMatchObject({ ok: true, fixable: true });
  });

  it('незакрытый гейт держит кнопку', () => {
    const sections = section({ kind: 'result', origin: 'gate' });
    const base = emptyDraft(context);
    const t = transition({ validators: [{ kind: 'result_present' }] });
    const emptyLines = windowConditionLines({
      transition: t,
      context,
      draft: base,
      attachmentCount: 0,
    });
    expect(windowCanSubmit({ sections, lines: emptyLines, draft: base })).toBe(false);
    const filled = { ...base, resultText: 'Сделано' };
    const filledLines = windowConditionLines({
      transition: t,
      context,
      draft: filled,
      attachmentCount: 0,
    });
    expect(windowCanSubmit({ sections, lines: filledLines, draft: filled })).toBe(true);
  });
});

describe('раздел «Трудозатраты» держит отправку окна (#866, AUD-009)', () => {
  const time = (mode: 'always' | 'if_empty' = 'always'): EffectiveSection => ({
    kind: 'time',
    mode,
    origin: 'form',
  });

  const submit = (
    hours: string,
    minutes = '',
    spentMinutes = 0,
    mode: 'always' | 'if_empty' = 'always',
  ) =>
    windowCanSubmit({
      sections: [time(mode)],
      lines: [],
      draft: { ...emptyDraft(context), time: { hours, minutes, comment: '', date: '' } },
      spentMinutes,
    });

  it('пустое поле необязательного раздела — отправить можно', () => {
    expect(submit('')).toBe(true);
  });

  it('валидный ввод — отправить можно, минуты не теряются', () => {
    expect(submit('2', '30')).toBe(true);
    const draft = {
      ...emptyDraft(context),
      time: { hours: '2', minutes: '30', comment: '', date: '' },
    };
    const body = buildExecuteBody({ sections: [time()], context, draft });
    expect(body.form?.time?.minutes).toBe(150);
  });

  it('нераспознанный ввод блокирует отправку; причина — формат', () => {
    expect(submit('abc')).toBe(false);
    expect(
      timeSectionIssue(
        time() as Extract<EffectiveSection, { kind: 'time' }>,
        { ...emptyDraft(context), time: { hours: 'abc', minutes: '', comment: '', date: '' } },
        0,
      ),
    ).toBe('format');
  });

  it('больше 24 часов за запись блокирует отправку; причина — предел', () => {
    expect(submit('30')).toBe(false);
    expect(
      timeSectionIssue(
        time() as Extract<EffectiveSection, { kind: 'time' }>,
        { ...emptyDraft(context), time: { hours: '30', minutes: '', comment: '', date: '' } },
        0,
      ),
    ).toBe('limit');
  });

  it('режим if_empty при уже учтённом времени не блокирует даже невалидный ввод', () => {
    expect(submit('abc', '', 30, 'if_empty')).toBe(true);
    expect(submit('30', '', 30, 'if_empty')).toBe(true);
  });
});

describe('поля процесса в условиях окна (#431, Р7)', () => {
  const CF = '50000000-0000-4000-8000-000000000001';
  const CF_MISSING = '50000000-0000-4000-8000-000000000002';

  it('ключ cf.* считается по черновику; архивный/неизвестный не блокирует (W16-15)', () => {
    const cfContext: TransitionWindowContext = {
      ...context,
      customFieldDefinitions: [{ id: CF, name: 'Шифр', type: 'text' } as never],
    };
    const t = transition({
      validators: [{ kind: 'fields_required', fields: [`cf.${CF}`, `cf.${CF_MISSING}`] }],
    });
    const empty = windowConditionLines({
      transition: t,
      context: cfContext,
      draft: emptyDraft(cfContext),
      attachmentCount: 0,
    });
    expect(empty[0]?.ok).toBe(false);
    expect(empty[0]?.missingFields).toEqual([`cf.${CF}`]);
    const filled = windowConditionLines({
      transition: t,
      context: cfContext,
      draft: {
        ...emptyDraft(cfContext),
        fields: { ...cfContext.fields, customFields: { [CF]: '№ 12' } },
      },
      attachmentCount: 0,
    });
    // Архивный/неизвестный ключ не блокирует — гейт совпадает с сервером.
    expect(filled[0]?.ok).toBe(true);
    expect(filled[0]?.missingFields).toEqual([]);
  });

  it('fields_required проверяет полный validator.fields даже при частичном reason.fields (W16-16)', () => {
    const prefilledCtx: TransitionWindowContext = {
      ...context,
      fields: { ...context.fields, description: 'Изначально заполнено', deadline: null },
    };
    const t = transition({
      validators: [{ kind: 'fields_required', fields: ['description', 'deadline'] }],
      blockedBy: [{ kind: 'fields_required', fields: ['deadline'] }],
    });
    const clearedDesc = windowConditionLines({
      transition: t,
      context: prefilledCtx,
      draft: {
        ...emptyDraft(prefilledCtx),
        fields: {
          ...prefilledCtx.fields,
          description: '',
          deadline: '2026-10-30T10:00:00.000Z',
        },
      },
      attachmentCount: 0,
    });
    expect(clearedDesc[0]?.ok).toBe(false);
    expect(clearedDesc[0]?.missingFields).toEqual(['description']);
  });

  it('fields_required проверяет системные поля резолюции письма (#465)', () => {
    const letterCtx: TransitionWindowContext = {
      ...context,
      fields: {
        ...context.fields,
        letter: {
          resolution: '',
          executorId: null,
          addresseeId: null,
          projectId: null,
          observerIds: [],
          readerIds: [],
        },
      },
    };
    const t = transition({
      validators: [
        {
          kind: 'fields_required',
          fields: ['resolution', 'executor', 'addressee', 'project', 'readers'],
        },
      ],
    });
    const empty = windowConditionLines({
      transition: t,
      context: letterCtx,
      draft: emptyDraft(letterCtx),
      attachmentCount: 0,
    });
    expect(empty[0]?.ok).toBe(false);

    const filled = windowConditionLines({
      transition: t,
      context: letterCtx,
      draft: {
        ...emptyDraft(letterCtx),
        fields: {
          ...letterCtx.fields,
          letter: {
            resolution: 'Проработать с конструкторами',
            executorId: 'u1',
            addresseeId: 'u2',
            projectId: 'p1',
            observerIds: ['u3'],
            readerIds: ['u4'],
          },
        },
      },
      attachmentCount: 0,
    });
    expect(filled[0]?.ok).toBe(true);
  });
});
