import type {
  ChatMessage,
  CustomFieldValue,
  EffectiveSection,
  ExecuteTransitionBody,
} from '@nodus/contracts';

import { countDraftResultFiles, selectedDraftAttachments } from './draft-files.js';
import {
  draftAttachmentIds,
  draftFileIds,
  draftMessageIds,
  emptyDraft,
  type WindowDraft,
} from './use-window-draft.js';
import type { TransitionWindowContext } from './window-context.js';

/** Индикатор состояния предзаполненного итога в шапке секции «Итог работы» (#2090). */
export type ResultSectionStatus = 'from_chat' | 'ready' | 'new_version';

/**
 * Для старых записей итогов из БД (созданных ПКМ до #2090 с `text: ''` и `messageIds`)
 * восстанавливает текст из загруженных сообщений чата, чтобы итог сразу отображался
 * готовым в редакторе окна завершения задачи.
 */
export function legacyChatResultText(
  lastResult: TransitionWindowContext['lastResult'],
  messages: readonly ChatMessage[] | undefined,
): string {
  if (!lastResult || lastResult.text.trim().length > 0 || lastResult.messageIds.length === 0) {
    return '';
  }
  if (!messages || messages.length === 0) return '';
  const byId = new Map(messages.map((message) => [message.id, message]));
  return lastResult.messageIds
    .map((id) => byId.get(id)?.text.trim() ?? '')
    .filter(Boolean)
    .join('\n\n')
    .slice(0, 5000);
}

/** Проверяет, изменился ли набор файлов или сообщений относительно прошлой ревизии. */
function isResultLinksChanged(
  previous: TransitionWindowContext['lastResult'],
  messageIds: readonly string[],
  attachmentIds: readonly string[],
  fileIds: readonly string[],
): boolean {
  const prevMessageIds = previous?.messageIds ?? [];
  const prevAttachmentIds = previous?.attachmentIds ?? [];
  const prevFileIds = previous?.fileIds ?? (previous?.files ?? []).map((file) => file.fileId);
  return (
    messageIds.length !== prevMessageIds.length ||
    messageIds.some((id) => !prevMessageIds.includes(id)) ||
    attachmentIds.length !== prevAttachmentIds.length ||
    attachmentIds.some((id) => !prevAttachmentIds.includes(id)) ||
    fileIds.length !== prevFileIds.length ||
    fileIds.some((id) => !prevFileIds.includes(id))
  );
}

/**
 * Определяет статус предзаполненного итога для заголовка секции «Итог работы» (#2090):
 * - `null`, если итога в задаче ещё не было;
 * - `'new_version'`, если пользователь изменил текст или состав файлов готового итога;
 * - `'from_chat'`, если готовый итог взят из сообщения чата и не изменялся;
 * - `'ready'`, если готовый итог уже был заполнен вручную и не изменялся.
 */
export function resolveResultSectionStatus({
  lastResult,
  effectiveResultText,
  baseResultText,
  draft,
}: {
  lastResult: TransitionWindowContext['lastResult'];
  effectiveResultText: string;
  baseResultText: string;
  draft: WindowDraft;
}): ResultSectionStatus | null {
  if (!lastResult) return null;
  const textChanged = effectiveResultText.trim() !== baseResultText.trim();
  const linksChanged = isResultLinksChanged(
    lastResult,
    draftMessageIds(draft),
    draftAttachmentIds(draft),
    draftFileIds(draft),
  );
  if (textChanged || linksChanged) return 'new_version';
  return lastResult.messageIds.length > 0 ? 'from_chat' : 'ready';
}

/**
 * Собирает `form.result` для `ExecuteTransitionBody` (#380, #2090):
 * - при неизменённом итоге возвращает `undefined` (дублирующая ревизия не создаётся);
 * - при изменении текста отвязывает чисто текстовые `carried`-сообщения без выбранных
 *   файлов, чтобы новая версия итога не дублировала старую цитату чата;
 * - для сообщений-носителей оставшихся файлов явно фиксирует их `attachmentIds`;
 * - не отправляет полностью пустой итог (без текста, сообщений и файлов).
 */
export function buildResultFormPayload({
  sections,
  context,
  draft,
  baseResultText,
  resultMessages,
}: {
  sections: readonly EffectiveSection[];
  context: TransitionWindowContext;
  draft: WindowDraft;
  /** Исходный текст готового итога (с учётом legacy-гидратации из сообщения чата). */
  baseResultText?: string;
  /** Загруженные сообщения `draftMessageIds(draft)` — для отделения текстовых цитат от файлов. */
  resultMessages?: readonly ChatMessage[];
}): NonNullable<ExecuteTransitionBody['form']>['result'] | undefined {
  const hasResultSection = sections.some((s) => s.kind === 'result' || s.kind === 'result_files');
  if (!hasResultSection) return undefined;

  const previous = context.lastResult;
  const hasTextSection = sections.some((s) => s.kind === 'result');
  const text = hasTextSection ? draft.resultText.trim() : (previous?.text ?? '');
  const prevText = (baseResultText ?? previous?.text ?? '').trim();
  const textChanged = hasTextSection && text !== prevText;

  let messageIds = draftMessageIds(draft);
  let attachmentIds = draftAttachmentIds(draft);
  const fileIds = draftFileIds(draft);
  const prevFileIds = previous?.fileIds ?? (previous?.files ?? []).map((file) => file.fileId);

  const linksChanged = isResultLinksChanged(previous, messageIds, attachmentIds, fileIds);
  if (!textChanged && !linksChanged) return undefined;

  // Пользователь изменил текст готового итога: создаётся новая версия итога.
  // Чисто текстовые `carried`-сообщения без выбранных файлов не переносятся в новую версию,
  // а сообщения-носители оставшихся файлов сохраняют явный список `attachmentIds`.
  if (textChanged && resultMessages !== undefined) {
    const selectedFiles = selectedDraftAttachments(draft, resultMessages);
    messageIds = [...new Set(selectedFiles.map((entry) => entry.messageId))];
    attachmentIds = [...new Set(selectedFiles.map((entry) => entry.attachment.id))];
  }

  if (text.length === 0 && messageIds.length === 0 && fileIds.length === 0) {
    return undefined;
  }

  return {
    text,
    messageIds,
    attachmentIds,
    ...(fileIds.length > 0 || prevFileIds.length > 0 ? { fileIds } : {}),
  };
}

/** Снимок пользовательского ввода окна перехода без авто-вычисляемых метаданных состава проекта. */
function userDirtySnapshot(draft: WindowDraft): string {
  return JSON.stringify({ ...draft, projectComposition: null, projectCompositionMeta: null });
}

/**
 * Вычисляет производное состояние итога в активной сессии окна перехода (#2090):
 * - гидратирует `resultText` для старых записей из чата (`text: ''`, `messageIds: [...]`)
 *   без ложного `isDirty`, пока пользователь сам не начал править поле;
 * - считает число файлов итога и тихий статус шапки секции «Итог работы».
 */
export function deriveSessionResultState({
  mode,
  context,
  prefill,
  draft,
  resultTextEdited,
  messages,
}: {
  mode: 'live' | 'preview';
  context: TransitionWindowContext | null;
  prefill?: Readonly<Record<string, CustomFieldValue>>;
  draft: WindowDraft;
  resultTextEdited: boolean;
  messages: readonly ChatMessage[] | undefined;
}): {
  effectiveDraft: WindowDraft;
  baseResultText: string;
  isDirty: boolean;
  attachmentCount: number;
  resultStatus: ResultSectionStatus | null;
} {
  const lastResult = context?.lastResult ?? null;
  const legacyText = legacyChatResultText(lastResult, messages);
  const baseResultText = lastResult?.text.trim() ? lastResult.text : legacyText;
  const effectiveDraft =
    !resultTextEdited && !draft.resultText && legacyText
      ? { ...draft, resultText: legacyText }
      : draft;
  const initialDraftJson = context
    ? userDirtySnapshot(
        (() => {
          const base = emptyDraft(context, prefill);
          return !base.resultText && legacyText ? { ...base, resultText: legacyText } : base;
        })(),
      )
    : '';
  const isDirty =
    mode === 'live' &&
    initialDraftJson !== '' &&
    userDirtySnapshot(effectiveDraft) !== initialDraftJson;
  const attachmentCount = countDraftResultFiles(effectiveDraft, messages ?? []);
  const resultStatus =
    mode === 'live'
      ? resolveResultSectionStatus({
          lastResult,
          effectiveResultText: effectiveDraft.resultText,
          baseResultText,
          draft: effectiveDraft,
        })
      : null;
  return { effectiveDraft, baseResultText, isDirty, attachmentCount, resultStatus };
}
