import type { QueryClient, QueryKey } from '@tanstack/react-query';
import type {
  ExecuteLetterTransitionResult,
  ExecuteTransitionBody,
  LetterBox,
  LetterDetail,
  LetterListItem,
} from '@nodus/contracts';
import { ErrorCode, errorMessages, ui } from '@nodus/contracts';
import { toast } from 'sonner';

import { ApiError } from '../../../shared/api-client.js';
import { lettersKeys } from '../../../shared/api/letters-keys.js';
import { mapLetterInPages, type LettersPages } from '../../../shared/api/letters-list.js';

/** Кэш писем (#55): строка из карточки, правка/удаление во всех списках,
 *  разбор ошибок регистрации по `ErrorCode` (не по тексту). */

/** Точечный снимок строки письма в конкретном кэшированном списке. */
export interface LetterListEntrySnapshot {
  queryKey: QueryKey;
  pageIndex: number;
  itemIndex: number;
  item: LetterListItem;
}

/** Снимки строки письма по всем кэшированным спискам, в которых она присутствовала. */
export type LetterListsSnapshot = LetterListEntrySnapshot[];

/** Снимок строки письма по точным `QueryKey` всех списков, где она была (patterns.md:108).
 *  При откате ошибки запись возвращается строго в исходные списки и на своё место,
 *  не засоряя отфильтрованные списки и не затирая параллельные мутации других писем. */
export function snapshotLetterLists(queryClient: QueryClient, id: string): LetterListsSnapshot {
  const snapshots: LetterListsSnapshot = [];
  const allQueries = queryClient.getQueriesData<LettersPages>({
    queryKey: lettersKeys.lists(),
  });
  for (const [queryKey, data] of allQueries) {
    if (!data) continue;
    for (let pageIndex = 0; pageIndex < data.pages.length; pageIndex += 1) {
      const page = data.pages[pageIndex];
      if (!page) continue;
      const itemIndex = page.items.findIndex((item) => item.id === id);
      if (itemIndex !== -1) {
        snapshots.push({ queryKey, pageIndex, itemIndex, item: page.items[itemIndex]! });
        break;
      }
    }
  }
  return snapshots;
}

/** Преобразует детальную карточку письма в строку списка с сохранением атрибутов и формул. */
export function listItemOf(letter: LetterDetail): LetterListItem {
  return {
    id: letter.id,
    typeId: letter.typeId,
    direction: letter.direction,
    stage: letter.stage,
    regNumber: letter.regNumber,
    regDate: letter.regDate,
    registeredAt: letter.registeredAt,
    receivedAt: letter.receivedAt,
    source: letter.source,
    mailFromName: letter.mailFromName,
    mailFromAddress: letter.mailFromAddress,
    subject: letter.subject,
    counterparty: letter.counterparty,
    theirNumber: letter.theirNumber,
    theirDate: letter.theirDate,
    receiptMethod: letter.receiptMethod,
    project: letter.project,
    addressee: letter.addressee,
    executor: letter.executor,
    resolver: letter.resolver,
    author: letter.author,
    signedBy: letter.signedBy,
    signedAt: letter.signedAt,
    signMethod: letter.signMethod,
    sentAt: letter.sentAt,
    sendMethod: letter.sendMethod,
    replies: letter.replies,
    assignmentsTotal: letter.assignmentsTotal,
    assignmentsClosed: letter.assignmentsClosed,
    spentMinutes: letter.spentMinutes,
    closedReason: letter.closedReason,
    responseDeadline: letter.responseDeadline,
    replyTo: letter.replyTo,
    attachmentCount: letter.attachmentCount,
    // Карточку открыли — письмо просмотрено (карточка всегда «я открывал»).
    viewed: letter.viewed,
    confidential: letter.confidential,
    ...(letter.customFields !== undefined ? { customFields: letter.customFields } : {}),
    ...(letter.customFieldRefs !== undefined ? { customFieldRefs: letter.customFieldRefs } : {}),
    ...(letter.customFieldFormulas !== undefined
      ? { customFieldFormulas: letter.customFieldFormulas }
      : {}),
    ...(letter.requiresMyAction !== undefined ? { requiresMyAction: letter.requiresMyAction } : {}),
    ...(letter.hasUnreadChat !== undefined ? { hasUnreadChat: letter.hasUnreadChat } : {}),
  };
}

/** Мержит свежую строку из карточки поверх прежней строки списка, сохраняя list-only поля
 *  (`requiresMyAction`, `hasUnreadChat` и др.), если они отсутствуют (`undefined`) в `next`. */
function mergeListItem(prev: LetterListItem, next: LetterListItem): LetterListItem {
  const merged: Record<string, unknown> = { ...prev };
  for (const [key, value] of Object.entries(next)) {
    if (value !== undefined) merged[key] = value;
  }
  return merged as LetterListItem;
}

/** Вкладка, которой принадлежит письмо (null — ни одной: входящее закрыто без регистрации). */
export function boxOfLetter(
  letter: Pick<LetterListItem, 'registeredAt' | 'direction' | 'stage'>,
): LetterBox | null {
  // Исходящее всегда живёт во вкладке «Исходящие» (и черновик, и маршрутное, и зарегистрированное, #464).
  if (letter.direction === 'outgoing') return 'outgoing';
  if (letter.registeredAt !== null) return 'incoming';
  return letter.stage.systemState === 'backlog' ? 'new' : null;
}

/** Письмо во всех списках: строка обновляется с сохранением list-only полей, а где вкладка
 *  больше не совпадает (зарегистрировали из «Новых») — уходит из списка. */
export function syncLetterInLists(
  queryClient: QueryClient,
  id: string,
  next: LetterListItem | null,
) {
  for (const [key] of queryClient.getQueriesData<LettersPages>({
    queryKey: lettersKeys.lists(),
  })) {
    const box = key[2] as LetterBox | 'registered';
    queryClient.setQueryData<LettersPages>(key, (data) =>
      mapLetterInPages(data, id, (prev) => {
        if (!next) return null;
        const merged = mergeListItem(prev, next);
        const own = boxOfLetter(merged);
        const fits = box === 'registered' ? merged.registeredAt !== null : own === box;
        return fits ? merged : null;
      }),
    );
  }
}

/** Точечный откат: восстанавливает строку письма строго в тех кэшированных списках
 *  (`QueryKey`), из которых был снят снимок `snapshotLetterLists` (#522). */
export function restoreLetterInLists(
  queryClient: QueryClient,
  id: string,
  snapshot: LetterListsSnapshot | null,
) {
  if (!snapshot || snapshot.length === 0) return;
  for (const entry of snapshot) {
    const current = queryClient.getQueryData<LettersPages>(entry.queryKey);
    if (!current || current.pages.length === 0) continue;
    const targetPageIndex = Math.min(entry.pageIndex, current.pages.length - 1);
    const pages = current.pages.map((page, index) => {
      const cleaned = page.items.filter((letter) => letter.id !== id);
      if (index !== targetPageIndex) return { ...page, items: cleaned };
      const insertAt = Math.min(entry.itemIndex, cleaned.length);
      return {
        ...page,
        items: [...cleaned.slice(0, insertAt), entry.item, ...cleaned.slice(insertAt)],
      };
    });
    queryClient.setQueryData<LettersPages>(entry.queryKey, { ...current, pages });
  }
}

/** Ответ сервера с письмом — в карточку и списки одним ходом. */
export function applyLetter(queryClient: QueryClient, letter: LetterDetail) {
  queryClient.setQueryData(lettersKeys.detail(letter.id), letter);
  syncLetterInLists(queryClient, letter.id, listItemOf(letter));
}

/** 422 регистрации/связи → поле и причина (подсветка у поля). */
export function registrationIssueOf(error: unknown) {
  if (!(error instanceof ApiError)) return null;
  const codes =
    error.code === ErrorCode.LETTER_REGISTRATION_INVALID ||
    error.code === ErrorCode.LETTER_RELATION_INVALID;
  if (!codes) return null;
  const field = error.details?.field;
  const reason = error.details?.reason;
  return typeof field === 'string' && typeof reason === 'string'
    ? ({ field, reason } as { field: string; reason: string })
    : null;
}

/** 409 повторной регистрации (Р3) — номер, который уже выдан. */
export function alreadyRegisteredNumber(error: unknown): string | null {
  if (!(error instanceof ApiError) || error.code !== ErrorCode.LETTER_ALREADY_REGISTERED) {
    return null;
  }
  const number = error.details?.regNumber;
  return typeof number === 'string' ? number : '';
}

/** Текст ошибки мутации письма по коду. */
export function letterErrorText(error: unknown): string {
  const code = error instanceof ApiError ? error.code : undefined;
  return (code ? errorMessages[code as ErrorCode] : undefined) ?? ui.common.sendError;
}

/** Тост успеха перехода письма: регистрация с номером, закрытие нового или отправка исходящего. */
export function toastLetterTransition(
  result: ExecuteLetterTransitionResult,
  wasUnregistered: boolean,
  body?: ExecuteTransitionBody,
) {
  if (body?.form?.deliveryMail) {
    toast.success(ui.letters.outgoing.sentQueuedToast);
    return;
  }
  if (body?.form?.deliveryOther) {
    toast.success(ui.letters.outgoing.sentOtherToast);
    return;
  }
  if (wasUnregistered && result.letter.regNumber) {
    toast.success(`${ui.letters.pipeline.registeredToast} ${result.letter.regNumber}`);
  } else if (wasUnregistered && result.letter.direction === 'incoming') {
    toast.success(ui.letters.pipeline.closedToast);
  }
}
