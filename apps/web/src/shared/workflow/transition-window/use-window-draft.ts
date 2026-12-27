import { useCallback, useState } from 'react';
import type {
  CustomFieldRef,
  CustomFieldValue,
  LetterConfirmActorInput,
  LetterDeliveryMailInput,
  LetterDeliveryOtherInput,
  LetterRegistrationInput,
  ProjectCompositionInput,
  TaskResultFile,
} from '@nodus/contracts';
import { customFieldIdOfKey } from '@nodus/contracts';

import { EMPTY_TIME_ENTRY, type TimeEntryDraft } from '../../tasks/time-entry-fields.js';
import type { TransitionWindowContext, WindowFieldValues } from './window-context.js';

/** Выбранный файл итога: сообщение-носитель и конкретное вложение (#965). */
export interface DraftFile {
  messageId: string;
  attachmentId: string;
}

/** Черновик окна: введённое пользователем до отправки. */
/** Сводка валидности структуры проекта в окне перехода (по зонам ответственности секций). */
export interface WindowProjectCompositionMeta {
  newCount?: number;
  hasMissingRowFields?: boolean;
  hasIncompleteStarterWorks?: boolean;
}

export interface WindowDraft {
  fields: WindowFieldValues;
  time: TimeEntryDraft;
  /** Текст итога (префилл — последняя ревизия). */
  resultText: string;
  /** Файлы-вложения, выбранные в разделе «Файлы итога» (#965). */
  files: DraftFile[];
  /** Сообщения, отмеченные как отчёт в разделе «Сообщения». */
  messages: string[];
  /** id прежней ревизии итога: переносятся, пока пользователь их не заменил. */
  carried: string[];
  /** Вложения прежней ревизии; пусто — все вложения `carried`. */
  carriedAttachments: string[];
  /** Прямые файлы результата задачи (`task_results.file_ids`, #1848, #1916). */
  directFiles?: TaskResultFile[];
  /** Перенесённые `fileIds` прежнего итога (fallback, если гидратированные `files` не переданы). */
  carriedFileIds?: string[];
  comment: string;
  /** Раздел «Регистрация» (#55): валидный ввод хоста или null (форма не
   *  дозаполнена) — окно не знает формы письма, только её итог. */
  registration: LetterRegistrationInput | null;
  /** Раздел «Отправка по почте» (#464). */
  deliveryMail: LetterDeliveryMailInput | null;
  /** Раздел «Отправка иным способом» (#464). */
  deliveryOther: LetterDeliveryOtherInput | null;
  /** Раздел «Подтверждение подписавшего» (#464). */
  confirmActor: LetterConfirmActorInput | null;
  /** Раздел «Состав проекта» (#468): выбранные папки к созданию. */
  projectComposition: ProjectCompositionInput | null;
  /** Управляемое состояние выбора «Состава проекта» (переживает переходы Назад/Далее). */
  projectCompositionSelection: unknown | null;
  /** Сводка валидности структуры проекта (объединяется патчами от секций состава и стартовых работ). */
  projectCompositionMeta: WindowProjectCompositionMeta | null;
}

export function emptyDraft(
  context: TransitionWindowContext,
  prefill?: Readonly<Record<string, CustomFieldValue>>,
): WindowDraft {
  const fields: WindowFieldValues = {
    ...context.fields,
    customFields: { ...context.fields.customFields },
    ...(context.fields.letter ? { letter: { ...context.fields.letter } } : {}),
  };
  // Префилл формульных слотов (#632, Р12): сервер посчитал значение при
  // открытии; поле остаётся редактируемым, в тело уйдёт значением.
  for (const [key, value] of Object.entries(prefill ?? {})) {
    if (value === null || value === undefined) continue;
    const id = customFieldIdOfKey(key);
    if (id) {
      fields.customFields[id] = value;
      continue;
    }
    switch (key) {
      case 'description':
        if (typeof value === 'string') fields.description = value;
        break;
      case 'deadline':
        if (typeof value === 'string') fields.deadline = value;
        break;
      case 'endDate':
        if (typeof value === 'string') fields.endDate = value.slice(0, 10);
        break;
      case 'assignee':
        if (typeof value === 'string') fields.assigneeId = value;
        break;
      case 'plannedMinutes':
        if (typeof value === 'number') fields.plannedMinutes = value;
        break;
      default:
        break;
    }
  }
  return {
    fields,
    time: { ...EMPTY_TIME_ENTRY },
    resultText: context.lastResult?.text ?? '',
    files: [],
    messages: [],
    carried: [...(context.lastResult?.messageIds ?? [])],
    carriedAttachments: [...(context.lastResult?.attachmentIds ?? [])],
    directFiles: [...(context.lastResult?.files ?? [])],
    carriedFileIds: [
      ...(context.lastResult?.fileIds ??
        (context.lastResult?.files ?? []).map((file) => file.fileId)),
    ],
    comment: '',
    registration: null,
    deliveryMail: null,
    deliveryOther: null,
    confirmActor: null,
    projectComposition: null,
    projectCompositionSelection: null,
    projectCompositionMeta: null,
  };
}

/** Все id сообщений итога, которые уйдут в ревизию (для lookup и подсчёта файлов). */
export function draftMessageIds(draft: WindowDraft): string[] {
  return [
    ...new Set([...draft.carried, ...draft.files.map((file) => file.messageId), ...draft.messages]),
  ];
}

/** Все id выбранных вложений итога (#965). */
export function draftAttachmentIds(draft: WindowDraft): string[] {
  return [
    ...new Set([...draft.carriedAttachments, ...draft.files.map((file) => file.attachmentId)]),
  ];
}

/** Все прямые `fileIds` результата, которые уйдут в новую ревизию итога (#1848, #1916). */
export function draftFileIds(draft: WindowDraft): string[] {
  return [
    ...new Set([
      ...(draft.carriedFileIds ?? []),
      ...(draft.directFiles ?? []).map((file) => file.fileId),
    ]),
  ];
}

/**
 * Состояние черновика окна перехода. Префилл — текущие значения полей и
 * последняя ревизия итога; разделы только меняют черновик, сервер решает
 * (пессимистичная отправка). Переключение выбранного файла в пикере —
 * добавление/снятие конкретного вложения, а не сообщения целиком (#965).
 */
/** Сливает ссылки значений пользовательских полей без дублей (приоритет у новых, W16-19). */
export function mergeFieldRefs(
  prev: readonly CustomFieldRef[],
  added: readonly CustomFieldRef[],
): CustomFieldRef[] {
  if (added.length === 0) return [...prev];
  const byKey = new Map<string, CustomFieldRef>();
  for (const ref of prev) byKey.set(`${ref.kind}:${ref.id}`, ref);
  for (const ref of added) byKey.set(`${ref.kind}:${ref.id}`, ref);
  return [...byKey.values()];
}

export function useWindowDraft(
  context: TransitionWindowContext | null,
  prefill?: Readonly<Record<string, CustomFieldValue>>,
) {
  // Ссылки выбранных в окне значений хранятся на уровне сессии черновика, чтобы переживать
  // переключение страниц многошагового окна перехода (W16-19).
  const [pickedRefs, setPickedRefs] = useState<CustomFieldRef[]>([]);
  const [draft, setDraft] = useState<WindowDraft>(() =>
    context
      ? emptyDraft(context, prefill)
      : {
          fields: {
            description: '',
            deadline: null,
            endDate: null,
            assigneeId: null,
            plannedMinutes: null,
            customFields: {},
          },
          time: { ...EMPTY_TIME_ENTRY },
          resultText: '',
          files: [],
          messages: [],
          carried: [],
          carriedAttachments: [],
          directFiles: [],
          carriedFileIds: [],
          comment: '',
          registration: null,
          deliveryMail: null,
          deliveryOther: null,
          confirmActor: null,
          projectComposition: null,
          projectCompositionSelection: null,
          projectCompositionMeta: null,
        },
  );

  const patch = (next: Partial<WindowDraft>) => setDraft((prev) => ({ ...prev, ...next }));
  /** Стабильные сеттеры разделов письма (безопасны в зависимостях `useEffect`). */
  const setRegistration = useCallback(
    (registration: LetterRegistrationInput | null) =>
      setDraft((prev) => ({ ...prev, registration })),
    [],
  );
  const setDeliveryMail = useCallback(
    (deliveryMail: LetterDeliveryMailInput | null) =>
      setDraft((prev) => ({ ...prev, deliveryMail })),
    [],
  );
  const setDeliveryOther = useCallback(
    (deliveryOther: LetterDeliveryOtherInput | null) =>
      setDraft((prev) => ({ ...prev, deliveryOther })),
    [],
  );
  const setConfirmActor = useCallback(
    (confirmActor: LetterConfirmActorInput | null) =>
      setDraft((prev) => ({ ...prev, confirmActor })),
    [],
  );

  return {
    draft,
    setFields: (fields: WindowFieldValues) => patch({ fields }),
    setTime: (time: TimeEntryDraft) => patch({ time }),
    setResultText: (resultText: string) => patch({ resultText }),
    setComment: (comment: string) => patch({ comment }),
    setRegistration,
    setDeliveryMail,
    setDeliveryOther,
    setConfirmActor,
    setProjectComposition: (projectComposition: ProjectCompositionInput | null) =>
      patch({ projectComposition }),
    setProjectCompositionSelection: (projectCompositionSelection: unknown | null) =>
      patch({ projectCompositionSelection }),
    setProjectCompositionMeta: (next: WindowProjectCompositionMeta | null) =>
      setDraft((prev) => ({
        ...prev,
        projectCompositionMeta:
          next === null ? null : { ...(prev.projectCompositionMeta ?? {}), ...next },
      })),
    toggleFile: (messageId: string, attachmentId: string, messageFiles: DraftFile[]) =>
      setDraft((prev) => {
        const carried = prev.carried.includes(messageId);
        if (carried && messageFiles.length > 0) {
          // Перенесённая ревизия: первый клик материализует её выбор в явные
          // пары и снимает/добавляет только этот файл; остальные файлы
          // сообщения не теряются (#965).
          const messageAttachmentIds = new Set(messageFiles.map((file) => file.attachmentId));
          const explicitlyCarried = new Set(prev.carriedAttachments);
          const carriedForMessage = prev.carriedAttachments.filter((id) =>
            messageAttachmentIds.has(id),
          );
          const current =
            carriedForMessage.length === 0
              ? messageFiles
              : messageFiles.filter((file) => explicitlyCarried.has(file.attachmentId));
          const selected = current.some((file) => file.attachmentId === attachmentId);
          const next = selected
            ? current.filter((file) => file.attachmentId !== attachmentId)
            : [...current, { messageId, attachmentId }];
          return {
            ...prev,
            files: [...prev.files.filter((file) => file.messageId !== messageId), ...next],
            carried: prev.carried.filter((id) => id !== messageId),
            carriedAttachments: prev.carriedAttachments.filter(
              (id) => !messageAttachmentIds.has(id),
            ),
          };
        }
        const exists = prev.files.some(
          (file) => file.messageId === messageId && file.attachmentId === attachmentId,
        );
        return {
          ...prev,
          files: exists
            ? prev.files.filter(
                (file) => !(file.messageId === messageId && file.attachmentId === attachmentId),
              )
            : [...prev.files, { messageId, attachmentId }],
          // Выбор из чата заменяет прежний перенос этих id (не дублируем).
          carried: prev.carried.filter((id) => id !== messageId),
          carriedAttachments: prev.carriedAttachments.filter((id) => id !== attachmentId),
        };
      }),
    toggleMessage: (messageId: string) =>
      setDraft((prev) => ({
        ...prev,
        messages: prev.messages.includes(messageId)
          ? prev.messages.filter((id) => id !== messageId)
          : [...prev.messages, messageId],
        carried: prev.carried.filter((id) => id !== messageId),
      })),
    addFiles: (entries: DraftFile[]) =>
      setDraft((prev) => {
        const messageIds = new Set(entries.map((entry) => entry.messageId));
        const unique = new Map(
          entries.map((entry) => [`${entry.messageId}:${entry.attachmentId}`, entry]),
        );
        return {
          ...prev,
          files: [
            ...prev.files.filter((file) => !messageIds.has(file.messageId)),
            ...unique.values(),
          ],
          carried: prev.carried.filter((id) => !messageIds.has(id)),
          carriedAttachments: prev.carriedAttachments.filter(
            (id) => !entries.some((entry) => entry.attachmentId === id),
          ),
        };
      }),
    /** Снять один файл перенесённой ревизии: остальные её вложения становятся
     *  явным выбором, чтобы результат не потерял остальные файлы (#965). */
    detachCarried: (messageId: string, allAttachmentIds: readonly string[], keep: DraftFile[]) =>
      setDraft((prev) => ({
        ...prev,
        files: [...prev.files.filter((file) => file.messageId !== messageId), ...keep],
        carried: prev.carried.filter((id) => id !== messageId),
        carriedAttachments: prev.carriedAttachments.filter((id) => !allAttachmentIds.includes(id)),
      })),
    /** Убрать прямой файл результата из черновика окна перехода (#1848, #1916). */
    removeDirectFile: (fileId: string) =>
      setDraft((prev) => ({
        ...prev,
        directFiles: (prev.directFiles ?? []).filter((file) => file.fileId !== fileId),
        carriedFileIds: (prev.carriedFileIds ?? []).filter((id) => id !== fileId),
      })),
    reset: () => {
      setPickedRefs([]);
      if (context) setDraft(emptyDraft(context, prefill));
    },
    pickedRefs,
    addFieldRefs: (added: readonly CustomFieldRef[]) => {
      if (added.length > 0) setPickedRefs((prev) => mergeFieldRefs(prev, added));
    },
  };
}
