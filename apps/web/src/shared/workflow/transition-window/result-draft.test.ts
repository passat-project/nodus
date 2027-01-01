import { describe, expect, it } from 'vitest';
import type { ChatMessage, EffectiveSection } from '@nodus/contracts';

import {
  buildResultFormPayload,
  deriveSessionResultState,
  legacyChatResultText,
  resolveResultSectionStatus,
} from './result-draft.js';
import { emptyDraft, type WindowDraft } from './use-window-draft.js';
import type { TransitionWindowContext } from './window-context.js';

const MSG_TEXT = '10000000-0000-4000-8000-000000000001';
const MSG_FILE = '10000000-0000-4000-8000-000000000002';
const ATT_1 = '20000000-0000-4000-8000-000000000001';

function makeMessage(id: string, text: string, withFile = false): ChatMessage {
  return {
    id,
    conversationId: 'conv-1',
    seq: 1,
    clientMessageId: `cm-${id}`,
    author: { id: 'u1', displayName: 'Иван Иванов', avatarUrl: null },
    text,
    replyToId: null,
    reply: null,
    deletedAt: null,
    pinned: false,
    forwardedFrom: null,
    threadRootId: null,
    threadRepliesCount: 0,
    reactions: [],
    attachments: withFile
      ? [
          {
            id: ATT_1,
            kind: 'file',
            fileId: 'f-1',
            name: 'Смета.pdf',
            mime: 'application/pdf',
            size: 1024,
            url: '/signed/f1',
            thumbnailUrl: null,
            width: null,
            height: null,
            durationMs: null,
            previewKind: 'pdf',
            pdfUrl: null,
          } as unknown as ChatMessage['attachments'][number],
        ]
      : [],
    editedAt: null,
    readAt: null,
    readBy: [],
    urgent: false,
    mentionedUserIds: [],
    linkPreview: null,
    createdAt: '2026-12-30T10:00:00.000Z',
  };
}

function makeContext(lastResult: TransitionWindowContext['lastResult']): TransitionWindowContext {
  return {
    entityId: 't1',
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
    lastResult,
    access: { canEdit: true, canLogTime: true, canCheck: true },
    submission: null,
    scope: 'entity',
    customFieldDefinitions: [],
    customFieldRefs: [],
  };
}

const RESULT_SECTIONS: EffectiveSection[] = [
  { kind: 'result', origin: 'form' },
  { kind: 'result_files', label: 'Файлы итога', origin: 'form' },
];

describe('result-draft (#2090)', () => {
  it('legacyChatResultText восстанавливает текст только для старых итогов без result.text', () => {
    const legacy = { text: '', messageIds: [MSG_TEXT], attachmentIds: [] };
    const messages = [makeMessage(MSG_TEXT, 'Согласовано заказчиком')];
    expect(legacyChatResultText(legacy, messages)).toBe('Согласовано заказчиком');

    const withText = { text: 'Свой текст', messageIds: [MSG_TEXT], attachmentIds: [] };
    expect(legacyChatResultText(withText, messages)).toBe('');
    expect(legacyChatResultText(null, messages)).toBe('');
  });

  it('resolveResultSectionStatus различает отсутствие итога, готовый итог, итог из чата и новую версию', () => {
    const noResultCtx = makeContext(null);
    expect(
      resolveResultSectionStatus({
        lastResult: null,
        effectiveResultText: 'Новый текст',
        baseResultText: '',
        draft: emptyDraft(noResultCtx),
      }),
    ).toBeNull();

    const chatCtx = makeContext({
      text: 'Готово из чата',
      messageIds: [MSG_TEXT],
      attachmentIds: [],
    });
    const chatDraft = emptyDraft(chatCtx);
    expect(
      resolveResultSectionStatus({
        lastResult: chatCtx.lastResult,
        effectiveResultText: 'Готово из чата',
        baseResultText: 'Готово из чата',
        draft: chatDraft,
      }),
    ).toBe('from_chat');
    expect(
      resolveResultSectionStatus({
        lastResult: chatCtx.lastResult,
        effectiveResultText: 'Готово из чата + уточнение',
        baseResultText: 'Готово из чата',
        draft: { ...chatDraft, resultText: 'Готово из чата + уточнение' },
      }),
    ).toBe('new_version');

    const manualCtx = makeContext({ text: 'Ручной итог', messageIds: [], attachmentIds: [] });
    expect(
      resolveResultSectionStatus({
        lastResult: manualCtx.lastResult,
        effectiveResultText: 'Ручной итог',
        baseResultText: 'Ручной итог',
        draft: emptyDraft(manualCtx),
      }),
    ).toBe('ready');
  });

  it('buildResultFormPayload: неизменённый готовый итог не создаёт дубль (включая legacy из чата)', () => {
    const legacyCtx = makeContext({ text: '', messageIds: [MSG_TEXT], attachmentIds: [] });
    const draft: WindowDraft = { ...emptyDraft(legacyCtx), resultText: 'Готово из чата' };
    expect(
      buildResultFormPayload({
        sections: RESULT_SECTIONS,
        context: legacyCtx,
        draft,
        baseResultText: 'Готово из чата',
        resultMessages: [makeMessage(MSG_TEXT, 'Готово из чата')],
      }),
    ).toBeUndefined();
  });

  it('buildResultFormPayload: правка текста готового итога из чата отвязывает чисто текстовое сообщение (новая версия)', () => {
    const chatCtx = makeContext({
      text: 'Черновик в чате',
      messageIds: [MSG_TEXT],
      attachmentIds: [],
    });
    const edited: WindowDraft = {
      ...emptyDraft(chatCtx),
      resultText: 'Финальная версия итога',
    };
    expect(
      buildResultFormPayload({
        sections: RESULT_SECTIONS,
        context: chatCtx,
        draft: edited,
        baseResultText: 'Черновик в чате',
        resultMessages: [makeMessage(MSG_TEXT, 'Черновик в чате')],
      }),
    ).toEqual({
      text: 'Финальная версия итога',
      messageIds: [],
      attachmentIds: [],
    });
  });

  it('buildResultFormPayload: при правке текста сохраняет файлы сообщения-носителя с явными attachmentIds', () => {
    const chatWithFileCtx = makeContext({
      text: 'Прикладываю смету',
      messageIds: [MSG_FILE],
      attachmentIds: [],
    });
    const edited: WindowDraft = {
      ...emptyDraft(chatWithFileCtx),
      resultText: 'Смета проверена и согласована',
    };
    expect(
      buildResultFormPayload({
        sections: RESULT_SECTIONS,
        context: chatWithFileCtx,
        draft: edited,
        baseResultText: 'Прикладываю смету',
        resultMessages: [makeMessage(MSG_FILE, 'Прикладываю смету', true)],
      }),
    ).toEqual({
      text: 'Смета проверена и согласована',
      messageIds: [MSG_FILE],
      attachmentIds: [ATT_1],
    });
  });

  it('buildResultFormPayload: очистка необязательного итога не отправляет пустую ревизию', () => {
    const manualCtx = makeContext({ text: 'Старый итог', messageIds: [], attachmentIds: [] });
    const cleared: WindowDraft = { ...emptyDraft(manualCtx), resultText: '   ' };
    expect(
      buildResultFormPayload({
        sections: RESULT_SECTIONS,
        context: manualCtx,
        draft: cleared,
        baseResultText: 'Старый итог',
        resultMessages: [],
      }),
    ).toBeUndefined();
  });

  it('deriveSessionResultState гидратирует legacy-итог из чата без isDirty и помечает новую версию после правки', () => {
    const legacyCtx = makeContext({ text: '', messageIds: [MSG_TEXT], attachmentIds: [] });
    const baseDraft = emptyDraft(legacyCtx);
    const messages = [makeMessage(MSG_TEXT, 'Текст сообщения из чата')];

    const hydrated = deriveSessionResultState({
      mode: 'live',
      context: legacyCtx,
      draft: baseDraft,
      resultTextEdited: false,
      messages,
    });
    expect(hydrated.effectiveDraft.resultText).toBe('Текст сообщения из чата');
    expect(hydrated.baseResultText).toBe('Текст сообщения из чата');
    expect(hydrated.isDirty).toBe(false);
    expect(hydrated.resultStatus).toBe('from_chat');

    const edited = deriveSessionResultState({
      mode: 'live',
      context: legacyCtx,
      draft: { ...baseDraft, resultText: 'Отредактированный итог' },
      resultTextEdited: true,
      messages,
    });
    expect(edited.effectiveDraft.resultText).toBe('Отредактированный итог');
    expect(edited.isDirty).toBe(true);
    expect(edited.resultStatus).toBe('new_version');
  });

  it('не обещает новую версию при полной очистке поля без файлов и сохраняет свежедобавленный файл при гонке lookup (#2090)', () => {
    const manualCtx = makeContext({ text: 'Ручной итог', messageIds: [], attachmentIds: [] });
    expect(
      resolveResultSectionStatus({
        lastResult: manualCtx.lastResult,
        effectiveResultText: '   ',
        baseResultText: 'Ручной итог',
        draft: { ...emptyDraft(manualCtx), resultText: '   ' },
        resultMessages: [],
      }),
    ).toBeNull();

    const chatCtx = makeContext({
      text: 'Из чата',
      messageIds: [MSG_TEXT],
      attachmentIds: [],
    });
    const chatMessages = [makeMessage(MSG_TEXT, 'Из чата')];
    expect(
      resolveResultSectionStatus({
        lastResult: chatCtx.lastResult,
        effectiveResultText: '',
        baseResultText: 'Из чата',
        draft: { ...emptyDraft(chatCtx), resultText: '' },
        resultMessages: chatMessages,
      }),
    ).toBeNull();

    // Правка текста + только что добавленный файл, которого ещё нет в resultMessages (гонка lookup).
    const newMsgId = '10000000-0000-4000-8000-000000000099';
    const newAttId = '20000000-0000-4000-8000-000000000099';
    const editedWithPendingFile: WindowDraft = {
      ...emptyDraft(chatCtx),
      resultText: 'Новая версия с файлом',
      files: [{ messageId: newMsgId, attachmentId: newAttId }],
    };
    expect(
      buildResultFormPayload({
        sections: RESULT_SECTIONS,
        context: chatCtx,
        draft: editedWithPendingFile,
        baseResultText: 'Из чата',
        resultMessages: chatMessages,
      }),
    ).toEqual({
      text: 'Новая версия с файлом',
      messageIds: [newMsgId],
      attachmentIds: [newAttId],
    });
  });

  it('legacyChatResultText не подставляет служебный текст сообщения-носителя файла («Файлы итога», #2090)', () => {
    const fileOnlyLast = { text: '', messageIds: [MSG_FILE], attachmentIds: [ATT_1] };
    const messages = [makeMessage(MSG_FILE, 'Файлы итога', true)];
    expect(legacyChatResultText(fileOnlyLast, messages)).toBe('');

    const ctx = makeContext(fileOnlyLast);
    const derived = deriveSessionResultState({
      mode: 'live',
      context: ctx,
      draft: emptyDraft(ctx),
      resultTextEdited: false,
      messages,
    });
    expect(derived.effectiveDraft.resultText).toBe('');
    expect(derived.resultStatus).toBeNull();
  });
});
