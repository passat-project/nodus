import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useRef } from 'react';
import type {
  ExecuteActionBody,
  ExecuteLetterTransitionResult,
  ExecuteTransitionBody,
  LetterDetail,
  PressSubmitBody,
  UpdateLetterBody,
  WorkflowAction,
  WorkflowTransition,
} from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { toast } from 'sonner';

import { api, apiUpload } from '../../../shared/api-client.js';
import { lettersKeys } from '../../../shared/api/letters-keys.js';
import type { LettersPages } from '../../../shared/api/letters-list.js';
import { letterWithMainDocument } from '../lib/letter-main-document.js';
import { chatKeys } from '../../../shared/chat/chat-keys.js';
import {
  isNumberConfirmCancelled,
  withEmptyNumberConfirm,
} from '../../../shared/custom-fields/number-confirm.js';
import { toastStepFailure } from '../../../shared/workflow/step-failure.js';
import {
  alreadyRegisteredNumber,
  applyLetter,
  letterErrorText,
  listItemOf,
  registrationIssueOf,
  restoreLetterInLists,
  snapshotLetterLists,
  syncLetterInLists,
  toastLetterTransition,
} from './letters-cache.js';

/**
 * Мутации писем (#55, Р16). ПЕССИМИСТИЧНЫ обоснованно: переход окна (номер
 * выдаёт сервер — юридически значимо; ввод не должен теряться), ручное
 * создание (файлы и письмо — атомарно на сервере), присоединение (состав
 * беседы решает сервер). ОПТИМИСТИЧНЫ (I4): правка регистрационных данных и
 * удаление спама из «Новых» — с откатом снапшотом.
 */

const listsStale = (queryClient: ReturnType<typeof useQueryClient>) => {
  // Открытый журнал писем обновляем сразу, а не только после F5 (#1454).
  void queryClient.invalidateQueries({ queryKey: lettersKeys.lists() });
  void queryClient.invalidateQueries({ queryKey: lettersKeys.counters() });
};

/** Обновление карточки, кнопок, действий, поручений, истории и чата письма после мутации маршрута. */
const applyLetterWorkflowResult = (
  queryClient: ReturnType<typeof useQueryClient>,
  result: ExecuteLetterTransitionResult,
) => {
  applyLetter(queryClient, result.letter);
  queryClient.setQueryData(lettersKeys.transitions(result.letter.id), result.transitions);
  void queryClient.invalidateQueries({ queryKey: lettersKeys.actions(result.letter.id) });
  void queryClient.invalidateQueries({ queryKey: lettersKeys.assignments(result.letter.id) });
  void queryClient.invalidateQueries({ queryKey: lettersKeys.history(result.letter.id) });
  void queryClient.invalidateQueries({ queryKey: chatKeys.byLetter(result.letter.id) });
  listsStale(queryClient);
};

/** Тост ошибки нажатия кнопки письма: отказ шага (#634) — заголовком и
 *  описанием, прочее — текстом по коду. */
function letterPressErrorToast(error: unknown): void {
  if (!toastStepFailure(error)) toast.error(letterErrorText(error));
}

/** Переход письма из окна/конвейера: письмо и НОВЫЕ кнопки одним ответом.
 *  Ключ идемпотентности — на попытку (письмо + кнопка): повтор после обрыва
 *  сети не выдаст второй номер. 422 полей и 409 повтора разбирает хост. */
export function useExecuteLetterTransition() {
  const queryClient = useQueryClient();
  const attempts = useRef(new Map<string, string>());
  return useMutation({
    // Пустое поле в номере (CTR-04): окно «Выдать так / Вернуться» и повтор с новым ключом.
    mutationFn: (vars: {
      letterId: string;
      transition: WorkflowTransition;
      body: ExecuteTransitionBody;
      wasUnregistered?: boolean;
    }) =>
      withEmptyNumberConfirm((confirmed) => {
        const slot = `${vars.letterId}:${vars.transition.id}`;
        if (confirmed) attempts.current.set(slot, crypto.randomUUID());
        const idempotencyKey = attempts.current.get(slot) ?? crypto.randomUUID();
        attempts.current.set(slot, idempotencyKey);
        return api<ExecuteLetterTransitionResult>(
          `/letters/${vars.letterId}/transitions/${vars.transition.id}`,
          {
            method: 'POST',
            body: confirmed ? { ...vars.body, confirmEmptyNumberParts: true } : vars.body,
            idempotencyKey,
          },
        );
      }),
    onSuccess: (result, vars) => {
      attempts.current.delete(`${vars.letterId}:${vars.transition.id}`);
      // Тост показываем в onSuccess мутации ДО applyLetter (и до автозакрытия карточки
      // в useCloseAfterRegistration): per-call onSuccess мог пропускаться после unmount.
      const prev = queryClient.getQueryData<LetterDetail>(lettersKeys.detail(vars.letterId));
      toastLetterTransition(result, vars.wasUnregistered ?? prev?.registeredAt === null, vars.body);
      applyLetterWorkflowResult(queryClient, result);
    },
    onError: (error) => {
      if (isNumberConfirmCancelled(error)) return;
      if (registrationIssueOf(error) || alreadyRegisteredNumber(error) !== null) return;
      letterPressErrorToast(error);
    },
  });
}

/** Нажатие действия письма (#633, аудит В1): окно пишет данные, статус прежний.
 *  Ответ — письмо и свежие кнопки; история перезапрашивается (аудит Б3). */
export function usePressLetterAction() {
  const queryClient = useQueryClient();
  const attempts = useRef(new Map<string, string>());
  return useMutation({
    // Пустое поле в номере (CTR-04): окно «Выдать так / Вернуться» и повтор с новым ключом.
    mutationFn: (vars: { letterId: string; action: WorkflowAction; body: ExecuteActionBody }) =>
      withEmptyNumberConfirm((confirmed) => {
        const slot = `${vars.letterId}:${vars.action.id}`;
        if (confirmed) attempts.current.set(slot, crypto.randomUUID());
        const idempotencyKey = attempts.current.get(slot) ?? crypto.randomUUID();
        attempts.current.set(slot, idempotencyKey);
        return api<ExecuteLetterTransitionResult>(
          `/letters/${vars.letterId}/actions/${vars.action.id}/press`,
          {
            method: 'POST',
            body: confirmed ? { ...vars.body, confirmEmptyNumberParts: true } : vars.body,
            idempotencyKey,
          },
        );
      }),
    onSuccess: (result, vars) => {
      attempts.current.delete(`${vars.letterId}:${vars.action.id}`);
      applyLetterWorkflowResult(queryClient, result);
    },
    onError: (error) => {
      if (isNumberConfirmCancelled(error)) return;
      letterPressErrorToast(error);
    },
  });
}

/** Отметка коллективной кнопки письма (#463, «Ознакомлен»; #464, «Согласовать» / «Подписать»):
 *  своя отметка в сборе (опционально с данными окна — комментарий, подтверждение подписи);
 *  при кворуме сервер переводит письмо. Ответ — письмо и кнопки. */
export function useSubmitLetterPress() {
  const queryClient = useQueryClient();
  const attempts = useRef(new Map<string, string>());
  return useMutation({
    mutationFn: (vars: { letterId: string; body?: PressSubmitBody }) => {
      const idempotencyKey = attempts.current.get(vars.letterId) ?? crypto.randomUUID();
      attempts.current.set(vars.letterId, idempotencyKey);
      return api<ExecuteLetterTransitionResult>(`/letters/${vars.letterId}/press/submit`, {
        method: 'POST',
        body: vars.body ?? {},
        idempotencyKey,
      });
    },
    onSuccess: (result, vars) => {
      attempts.current.delete(vars.letterId);
      applyLetterWorkflowResult(queryClient, result);
    },
    onError: (error) => {
      if (isNumberConfirmCancelled(error)) return;
      letterPressErrorToast(error);
    },
  });
}

/** Снимок и оптимистичная запись карточки и списков для мутаций с откатом. */
async function beginOptimisticLetter(
  queryClient: ReturnType<typeof useQueryClient>,
  targetId: string,
  transform: (prev: LetterDetail) => LetterDetail,
) {
  const key = lettersKeys.detail(targetId);
  await queryClient.cancelQueries({ queryKey: key });
  const previous = queryClient.getQueryData<LetterDetail>(key);
  const previousListSnapshot = snapshotLetterLists(queryClient, targetId);
  if (previous) {
    const next = transform(previous);
    queryClient.setQueryData(key, next);
    syncLetterInLists(queryClient, targetId, listItemOf(next));
  }
  return { targetId, previous, previousListSnapshot };
}

/** Откат оптимистичной правки письма строго по `context.targetId`. */
function rollbackOptimisticLetter(
  queryClient: ReturnType<typeof useQueryClient>,
  error: unknown,
  context?: Awaited<ReturnType<typeof beginOptimisticLetter>>,
) {
  if (context) {
    if (context.previous) {
      queryClient.setQueryData(lettersKeys.detail(context.targetId), context.previous);
    }
    restoreLetterInLists(queryClient, context.targetId, context.previousListSnapshot);
  }
  toast.error(letterErrorText(error));
}

/** Применяет обновлённую карточку и инвалидирует её переходы, действия и историю по `letter.id`. */
function applyUpdatedLetter(queryClient: ReturnType<typeof useQueryClient>, letter: LetterDetail) {
  applyLetter(queryClient, letter);
  void queryClient.invalidateQueries({ queryKey: lettersKeys.transitions(letter.id) });
  void queryClient.invalidateQueries({ queryKey: lettersKeys.actions(letter.id) });
  void queryClient.invalidateQueries({ queryKey: lettersKeys.history(letter.id) });
}

/** Выбор основного документа звездой («Основной документ письма» #56):
 *  вкладка «Письмо» меняется мгновенно (I4), ошибка — откат снапшотом. */
export function useSetMainDocument(id: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (attachmentId: string) =>
      api<LetterDetail>(`/letters/${id}/main-document`, {
        method: 'POST',
        body: { attachmentId },
      }),
    onMutate: (attachmentId) =>
      beginOptimisticLetter(queryClient, id, (prev) => letterWithMainDocument(prev, attachmentId)),
    onError: (error, _attachmentId, context) =>
      rollbackOptimisticLetter(queryClient, error, context),
    onSuccess: (letter) => applyUpdatedLetter(queryClient, letter),
  });
}

/** Правка регистрационных данных (В3): поле меняется сразу, ошибка — откат. */
export function useUpdateLetter(id: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (vars: { body: UpdateLetterBody; patch: Partial<LetterDetail> }) =>
      api<LetterDetail>(`/letters/${id}`, { method: 'PATCH', body: vars.body }),
    onMutate: ({ patch }) =>
      beginOptimisticLetter(queryClient, id, (prev) => ({ ...prev, ...patch })),
    onError: (error, _vars, context) => rollbackOptimisticLetter(queryClient, error, context),
    onSuccess: (letter) => applyUpdatedLetter(queryClient, letter),
    onSettled: () => listsStale(queryClient),
  });
}

/** Удаление спама из «Новых» (Р12): строка уходит сразу, ошибка — возврат. */
export function useDeleteSpamLetter() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (letterId: string) => api<void>(`/letters/${letterId}`, { method: 'DELETE' }),
    onMutate: async (letterId) => {
      const previousListSnapshot = snapshotLetterLists(queryClient, letterId);
      await queryClient.cancelQueries({ queryKey: lettersKeys.lists() });
      syncLetterInLists(queryClient, letterId, null);
      return { targetId: letterId, previousListSnapshot };
    },
    onError: (error, letterId, context) => {
      const targetId = context?.targetId ?? letterId;
      restoreLetterInLists(queryClient, targetId, context?.previousListSnapshot ?? null);
      toast.error(letterErrorText(error));
    },
    onSuccess: (_result, letterId) => {
      for (const key of [
        lettersKeys.detail(letterId),
        lettersKeys.history(letterId),
        lettersKeys.transitions(letterId),
      ]) {
        queryClient.removeQueries({ queryKey: key });
      }
      toast.success(ui.letters.spam.deletedToast);
    },
    onSettled: () => listsStale(queryClient),
  });
}

/** «Присоединиться к обсуждению» (Р10; редизайн #56 — канцелярия может
 *  начать обсуждение и до регистрации): участник со звуком, чат открывается. */
export function useJoinLetter(id: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => api<LetterDetail>(`/letters/${id}/join`, { method: 'POST' }),
    onSuccess: (letter) => {
      applyLetter(queryClient, letter);
      void queryClient.invalidateQueries({ queryKey: chatKeys.byLetter(letter.id) });
      void queryClient.invalidateQueries({ queryKey: lettersKeys.history(letter.id) });
      toast.success(ui.letters.card.joinedToast);
    },
    onError: (error) => toast.error(letterErrorText(error)),
  });
}

/** Пригласить коллегу в обсуждение (редизайн #56): право регистрации,
 *  любое состояние письма; состав беседы решает сервер — пессимистично. */
export function useInviteLetterParticipant(id: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (userIds: string[]) =>
      api<LetterDetail>(`/letters/${id}/participants`, { method: 'POST', body: { userIds } }),
    onSuccess: (letter) => {
      applyLetter(queryClient, letter);
      void queryClient.invalidateQueries({ queryKey: chatKeys.byLetter(letter.id) });
      void queryClient.invalidateQueries({ queryKey: lettersKeys.history(letter.id) });
      toast.success(ui.letters.card.invitedToast);
    },
    onError: (error) => toast.error(letterErrorText(error)),
  });
}

/** Ручное создание входящего (бумага): multipart — поля, затем файлы. */
export function useCreateManualLetter() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (vars: {
      typeId: string;
      files: File[];
      mainIndex: number;
      onProgress?: (fraction: number) => void;
    }) => {
      const form = new FormData();
      form.append('typeId', vars.typeId);
      form.append('mainIndex', String(vars.mainIndex));
      for (const file of vars.files) form.append('files', file, file.name);
      return apiUpload<LetterDetail>('/letters', form, {
        onProgress: vars.onProgress,
        mswBypassIfLive: 'letters',
      });
    },
    onSuccess: (letter) => {
      queryClient.setQueryData(lettersKeys.detail(letter.id), letter);
      // Новое письмо — сверху очереди «Новые» (без поиска), остальное догонит рефетч.
      queryClient.setQueryData<LettersPages>(lettersKeys.list('new'), (data) =>
        data
          ? {
              ...data,
              pages: data.pages.map((page, index) =>
                index === 0 ? { ...page, items: [listItemOf(letter), ...page.items] } : page,
              ),
            }
          : data,
      );
      listsStale(queryClient);
      toast.success(ui.letters.manual.createdToast);
    },
    onError: (error) => toast.error(letterErrorText(error)),
  });
}
