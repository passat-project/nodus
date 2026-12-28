// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { EffectiveSection, TaskResultFile, WorkflowTransition } from '@nodus/contracts';

import { buildExecuteBody } from './build-execute-body.js';
import { countDraftResultFiles } from './draft-files.js';
import { ResultFilesSection } from './sections/result-files-section.js';
import { draftFileIds, emptyDraft } from './use-window-draft.js';
import { windowConditionLines } from './window-conditions.js';
import type { TransitionWindowContext } from './window-context.js';

vi.mock('../../chat/message-lookup-api.js', () => ({
  useMessagesLookup: () => ({ data: { items: [] } }),
}));

vi.mock('../../chat/send-message.js', () => ({
  useSendChatMessage: () => ({ mutateAsync: vi.fn() }),
}));

const DIRECT_FILE: TaskResultFile = {
  id: 'att-1',
  fileId: '11111111-1111-4111-8111-111111111111',
  name: 'Итоговый_отчёт.pdf',
  mime: 'application/pdf',
  size: 2048,
  previewKind: 'pdf',
  url: '/files/1',
  pdfUrl: null,
};

const baseContext: TransitionWindowContext = {
  entityId: 't1',
  conversationId: 'c1',
  currentStageName: 'В работе',
  fields: {
    description: '',
    deadline: null,
    assigneeId: 'u1',
    plannedMinutes: null,
    customFields: {},
  },
  spentMinutes: 0,
  lastResult: {
    text: 'Черновик итога',
    messageIds: [],
    attachmentIds: [],
    fileIds: [DIRECT_FILE.fileId],
    files: [DIRECT_FILE],
  },
  access: { canEdit: true, canLogTime: true, canCheck: true },
  submission: null,
  scope: 'entity',
  customFieldDefinitions: [],
  customFieldRefs: [],
};

/** Unit-тесты прямых файлов результата в окне перехода (#1916, W1-02-1). */
describe('TransitionWindow — прямые файлы результата (#1916, W1-02-1)', () => {
  afterEach(cleanup);
  it('emptyDraft, draftFileIds и countDraftResultFiles учитывают прямые файлы lastResult', () => {
    const draft = emptyDraft(baseContext);
    expect(draft.directFiles).toEqual([DIRECT_FILE]);
    expect(draftFileIds(draft)).toEqual([DIRECT_FILE.fileId]);
    expect(countDraftResultFiles(draft, [])).toBe(1);
  });

  it('windowConditionLines засчитывает прямые файлы для гейтов result_files и result_present', () => {
    const draft = { ...emptyDraft(baseContext), resultText: '' };
    const transition: Pick<WorkflowTransition, 'validators' | 'blockedBy'> = {
      validators: [{ kind: 'result_files', min: 1 }, { kind: 'result_present' }],
      blockedBy: [{ kind: 'result_files', count: 0, min: 1 }],
    };
    const lines = windowConditionLines({
      transition,
      context: baseContext,
      draft,
      attachmentCount: countDraftResultFiles(draft, []),
    });
    expect(lines[0]?.ok).toBe(true);
    expect(lines[1]?.ok).toBe(true);
  });

  it('buildExecuteBody сохраняет fileIds при правке текста и передаёт [] при явном удалении файла', () => {
    const sections: EffectiveSection[] = [
      { kind: 'result', origin: 'form' },
      { kind: 'result_files', label: 'Файлы итога', origin: 'form' },
    ];
    const editedTextDraft = { ...emptyDraft(baseContext), resultText: 'Дописал текст' };
    const bodyWithText = buildExecuteBody({
      sections,
      context: baseContext,
      draft: editedTextDraft,
    });
    expect(bodyWithText.form?.result).toEqual({
      text: 'Дописал текст',
      messageIds: [],
      attachmentIds: [],
      fileIds: [DIRECT_FILE.fileId],
    });

    const removedFileDraft = {
      ...emptyDraft(baseContext),
      directFiles: [],
      carriedFileIds: [],
    };
    const bodyRemoved = buildExecuteBody({
      sections,
      context: baseContext,
      draft: removedFileDraft,
    });
    expect(bodyRemoved.form?.result).toEqual({
      text: 'Черновик итога',
      messageIds: [],
      attachmentIds: [],
      fileIds: [],
    });
  });

  it('ResultFilesSection отображает прямые файлы результата и удаляет их по клику на крестик', () => {
    const removeDirectFile = vi.fn();
    render(
      <ResultFilesSection
        section={{ kind: 'result_files', label: 'Файлы итога', origin: 'form' }}
        conversationId="c1"
        draft={emptyDraft(baseContext)}
        addFiles={vi.fn()}
        toggleFile={vi.fn()}
        detachCarried={vi.fn()}
        removeDirectFile={removeDirectFile}
        disabled={false}
      />,
    );

    expect(screen.getByText('Итоговый_отчёт.pdf')).toBeTruthy();
    const removeBtn = screen.getByLabelText('Убрать: Итоговый_отчёт.pdf');
    fireEvent.click(removeBtn);
    expect(removeDirectFile).toHaveBeenCalledWith(DIRECT_FILE.fileId);
  });
});
