import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { CreateOutgoingLetterBody, LetterDetail } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { toast } from 'sonner';

import { api, apiUpload } from '../../../shared/api-client.js';
import { lettersKeys } from '../../../shared/api/letters-keys.js';
import type { LettersPages } from '../../../shared/api/letters-list.js';
import { applyLetter, letterErrorText, listItemOf } from './letters-cache.js';

/** Роль загружаемого файла исходящего письма (#464). */
export type OutgoingAttachmentRole = 'main' | 'attachment' | 'signed_scan';

const listsStale = (queryClient: ReturnType<typeof useQueryClient>) => {
  void queryClient.invalidateQueries({ queryKey: lettersKeys.lists() });
  void queryClient.invalidateQueries({ queryKey: lettersKeys.counters() });
};

/** Создание исходящего письма (черновик или ответ на входящее, #464). */
export function useCreateOutgoingLetter() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: CreateOutgoingLetterBody) =>
      api<LetterDetail>('/letters/outgoing', {
        method: 'POST',
        body,
        idempotencyKey: crypto.randomUUID(),
      }),
    onSuccess: (letter, vars) => {
      queryClient.setQueryData(lettersKeys.detail(letter.id), letter);
      queryClient.setQueryData<LettersPages>(lettersKeys.list('outgoing'), (data) =>
        data
          ? {
              ...data,
              pages: data.pages.map((page, index) =>
                index === 0 ? { ...page, items: [listItemOf(letter), ...page.items] } : page,
              ),
            }
          : data,
      );
      if (vars.replyToLetterId) {
        void queryClient.invalidateQueries({
          queryKey: lettersKeys.detail(vars.replyToLetterId),
        });
      }
      listsStale(queryClient);
      toast.success(ui.letters.outgoing.createdToast);
    },
    onError: (error) => toast.error(letterErrorText(error)),
  });
}

/** Загрузка файлов в черновик исходящего (`main`/`attachment`) или скана (`signed_scan`). */
export function useUploadLetterAttachments(letterId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (vars: {
      role: OutgoingAttachmentRole;
      files: File[];
      onProgress?: (fraction: number) => void;
    }) => {
      const form = new FormData();
      form.append('role', vars.role);
      for (const file of vars.files) form.append('files', file, file.name);
      return apiUpload<LetterDetail>(`/letters/${letterId}/attachments`, form, {
        onProgress: vars.onProgress,
        mswBypassIfLive: 'letters',
      });
    },
    onSuccess: (letter) => {
      applyLetter(queryClient, letter);
      void queryClient.invalidateQueries({ queryKey: lettersKeys.transitions(letter.id) });
      void queryClient.invalidateQueries({ queryKey: lettersKeys.actions(letter.id) });
      void queryClient.invalidateQueries({ queryKey: lettersKeys.history(letter.id) });
      listsStale(queryClient);
    },
    onError: (error) => toast.error(letterErrorText(error)),
  });
}

/** Удаление вложения в черновике исходящего или скана подписи (#464). */
export function useDeleteLetterAttachment(letterId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (attachmentId: string) =>
      api<LetterDetail>(`/letters/${letterId}/attachments/${attachmentId}`, {
        method: 'DELETE',
        idempotencyKey: crypto.randomUUID(),
      }),
    onSuccess: (letter) => {
      applyLetter(queryClient, letter);
      void queryClient.invalidateQueries({ queryKey: lettersKeys.transitions(letter.id) });
      void queryClient.invalidateQueries({ queryKey: lettersKeys.actions(letter.id) });
      void queryClient.invalidateQueries({ queryKey: lettersKeys.history(letter.id) });
      listsStale(queryClient);
    },
    onError: (error) => toast.error(letterErrorText(error)),
  });
}
