import { describe, expect, it } from 'vitest';
import type { WorkflowTransition } from '@nodus/contracts';

import { emptyDraft } from './use-window-draft.js';
import { windowConditionLines } from './window-conditions.js';
import type { TransitionWindowContext } from './window-context.js';

/** Базовый контекст окна перехода для карточки письма без выбранного проекта. */
const letterContext: TransitionWindowContext = {
  entityId: 'l1',
  conversationId: 'c1',
  currentStageName: 'На рассмотрении',
  fields: {
    description: '',
    deadline: null,
    plannedMinutes: null,
    assigneeId: null,
    customFields: {},
    letter: {
      resolution: 'В работу',
      executorId: null,
      addresseeId: 'u1',
      projectId: null,
      observerIds: [],
      readerIds: [],
    },
  },
  spentMinutes: 0,
  lastResult: null,
  access: { canEdit: true, canCheck: true, canLogTime: true },
  submission: null,
  scope: 'entity',
  customFieldDefinitions: [],
  customFieldRefs: [],
};

/** Переход с серверным гейтом records «У письма указан проект». */
const projectGateTransition: WorkflowTransition = {
  id: 'tr-1',
  name: 'Расписать сразу',
  toStageId: 'st-2',
  toStageName: 'В работе',
  toStageState: 'active',
  toStageOutcome: null,
  toStageColor: 'info',
  toStageOrder: 1,
  display: 'button',
  intent: 'action',
  allowed: false,
  blockedBy: [{ kind: 'records', title: 'У письма указан проект' }],
  validators: [
    {
      kind: 'records',
      title: 'У письма указан проект',
      query: {
        subject: { kind: 'project' },
        quantifier: 'any',
        where: [],
      },
    },
  ],
  window: { sections: [] },
  canOverride: false,
  overrideRequired: false,
} as unknown as WorkflowTransition;

describe('windowConditionLines: гейт «У письма указан проект» (BIZ-02)', () => {
  it('снимает блокировку records-гейта после выбора проекта прямо в открытом окне', () => {
    const before = windowConditionLines({
      transition: projectGateTransition,
      context: letterContext,
      draft: emptyDraft(letterContext),
      attachmentCount: 0,
    });
    expect(before[0]?.ok).toBe(false);

    const after = windowConditionLines({
      transition: projectGateTransition,
      context: letterContext,
      draft: {
        ...emptyDraft(letterContext),
        fields: {
          ...letterContext.fields,
          letter: { ...letterContext.fields.letter!, projectId: 'proj-1' },
        },
      },
      attachmentCount: 0,
    });
    expect(after[0]?.ok).toBe(true);
  });
});
