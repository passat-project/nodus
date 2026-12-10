import { describe, expect, it } from 'vitest';
import type { EffectiveSection } from '@nodus/contracts';

import { buildExecuteBody } from './build-execute-body.js';
import { emptyDraft } from './use-window-draft.js';
import { windowCanSubmit } from './window-conditions.js';
import type { TransitionWindowContext } from './window-context.js';

/** Проверка раздельной валидации секций структуры проекта в `windowCanSubmit` (#468, #38). */
const context: TransitionWindowContext = {
  entityId: 'p1',
  conversationId: 'c1',
  currentStageName: 'Подготовка',
  fields: {
    description: '',
    deadline: null,
    endDate: null,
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

const COMP_SECTION: EffectiveSection = { kind: 'project_composition', origin: 'form' };
const TREE_SECTION: EffectiveSection = { kind: 'folder_tree_preview', origin: 'form' };
const WORKS_SECTION: EffectiveSection = { kind: 'starter_works', origin: 'form' };

describe('windowCanSubmit: секции структуры проекта (#468, #38)', () => {
  it('newCount === 0 не блокирует переход (папки могут быть уже созданы ранее)', () => {
    const draft = {
      ...emptyDraft(context),
      projectCompositionMeta: {
        newCount: 0,
        hasMissingRowFields: false,
        hasIncompleteStarterWorks: false,
      },
    };
    expect(windowCanSubmit({ sections: [COMP_SECTION], lines: [], draft })).toBe(true);
    expect(windowCanSubmit({ sections: [TREE_SECTION], lines: [], draft })).toBe(true);
  });

  it('hasIncompleteStarterWorks блокирует только секцию starter_works, не создавая deadlock на шаге 1', () => {
    const draft = {
      ...emptyDraft(context),
      projectCompositionMeta: {
        newCount: 3,
        hasMissingRowFields: false,
        hasIncompleteStarterWorks: true,
      },
    };
    expect(windowCanSubmit({ sections: [COMP_SECTION], lines: [], draft })).toBe(true);
    expect(windowCanSubmit({ sections: [TREE_SECTION], lines: [], draft })).toBe(true);
    expect(windowCanSubmit({ sections: [WORKS_SECTION], lines: [], draft })).toBe(false);
  });

  it('starter_works строго fail-closed при null или undefined meta (защита от перескока шага)', () => {
    const empty = emptyDraft(context);
    expect(windowCanSubmit({ sections: [WORKS_SECTION], lines: [], draft: empty })).toBe(false);

    const onlySelectMeta = {
      ...empty,
      projectCompositionMeta: { newCount: 2, hasMissingRowFields: false },
    };
    expect(windowCanSubmit({ sections: [WORKS_SECTION], lines: [], draft: onlySelectMeta })).toBe(
      false,
    );

    const readyMeta = {
      ...empty,
      projectCompositionMeta: {
        newCount: 2,
        hasMissingRowFields: false,
        hasIncompleteStarterWorks: false,
      },
    };
    expect(windowCanSubmit({ sections: [WORKS_SECTION], lines: [], draft: readyMeta })).toBe(true);
  });

  it('buildExecuteBody отправляет только разрешённые секциями части (folders / workOverrides)', () => {
    const comp = {
      folders: [
        {
          tempId: 'f1',
          treeNodeId: 'stage',
          kindId: '00000000-0000-4000-8000-000000000001',
          name: 'С',
        },
      ],
      workOverrides: [{ cardId: 'c1', assigneeId: '00000000-0000-4000-8000-000000000002' }],
    };
    const draft = { ...emptyDraft(context), projectComposition: comp };

    const onlyPreview = buildExecuteBody({ sections: [TREE_SECTION], context, draft });
    expect(onlyPreview.form?.projectComposition).toEqual({ folders: comp.folders });

    const onlyWorks = buildExecuteBody({ sections: [WORKS_SECTION], context, draft });
    expect(onlyWorks.form?.projectComposition).toEqual({
      folders: [],
      workOverrides: comp.workOverrides,
    });
  });
});
