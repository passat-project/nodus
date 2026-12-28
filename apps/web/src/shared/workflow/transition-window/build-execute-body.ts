import type { CustomFieldValue, EffectiveSection, ExecuteTransitionBody } from '@nodus/contracts';
import { customFieldIdOfKey, isCustomFieldValueFilled } from '@nodus/contracts';

import { timeEntryBody } from '../../tasks/time-entry-fields.js';
import {
  draftAttachmentIds,
  draftFileIds,
  draftMessageIds,
  type WindowDraft,
} from './use-window-draft.js';
import type { LetterWindowFields, TransitionWindowContext } from './window-context.js';

/**
 * Сборщик тела выполнения перехода (#380) — чистая функция: отправляется
 * только изменённое (поля — дифф с текущими, итог — при смене текста или
 * набора сообщений), пустое не уходит. Без раздела «Итог» текст берётся из
 * прежней ревизии; id прежнего итога переносятся, пока пользователь их не
 * заменил (файл итога — сообщение чата, канон #252).
 */
export function buildExecuteBody({
  sections,
  context,
  draft,
}: {
  sections: readonly EffectiveSection[];
  context: TransitionWindowContext;
  draft: WindowDraft;
}): ExecuteTransitionBody {
  const form: NonNullable<ExecuteTransitionBody['form']> = {};
  const fieldsSection = sections.find((s) => s.kind === 'fields');

  if (fieldsSection?.kind === 'fields') {
    const fields: NonNullable<NonNullable<typeof form.fields>> = {};
    const allowed = new Set(fieldsSection.fields);
    // Формульные слоты окна (#632, Р12) отправляются ВСЕГДА, даже без
    // правки: иначе дифф-механика опустит нетронутое поле и снимок в
    // журнале перехода не сохранится (F2).
    const formulaKeys = new Set(Object.keys(fieldsSection.formulas ?? {}));
    const description = draft.fields.description.trim();
    if (
      allowed.has('description') &&
      (description !== context.fields.description || formulaKeys.has('description')) &&
      description
    ) {
      fields.description = description;
    }
    if (allowed.has('deadline')) {
      // null — человек очистил срок («Убрать срок»): очистка уходит явно.
      // Формульный слот с null — «нет значения», а не очистка: молчим.
      if (draft.fields.deadline !== context.fields.deadline) {
        fields.deadline = draft.fields.deadline;
      } else if (formulaKeys.has('deadline') && draft.fields.deadline !== null) {
        fields.deadline = draft.fields.deadline;
      }
    }
    if (allowed.has('endDate')) {
      const nextEndDate = draft.fields.endDate ?? null;
      const prevEndDate = context.fields.endDate ?? null;
      if (nextEndDate !== prevEndDate) {
        fields.endDate = nextEndDate;
      } else if (formulaKeys.has('endDate') && nextEndDate !== null) {
        fields.endDate = nextEndDate;
      }
    }
    if (
      allowed.has('assignee') &&
      (draft.fields.assigneeId !== context.fields.assigneeId || formulaKeys.has('assignee'))
    ) {
      if (draft.fields.assigneeId) fields.assigneeId = draft.fields.assigneeId;
    }
    if (allowed.has('plannedMinutes')) {
      // null — осознанная очистка поля человеком (пустой ввод).
      if (draft.fields.plannedMinutes !== context.fields.plannedMinutes) {
        fields.plannedMinutes = draft.fields.plannedMinutes;
      } else if (formulaKeys.has('plannedMinutes') && draft.fields.plannedMinutes !== null) {
        fields.plannedMinutes = draft.fields.plannedMinutes;
      }
    }
    // Поля процесса (#431, Р7): уходят только реально изменённые значения;
    // очистка в окне не выражается (раздел «дозаполнить», не «очистить»).
    const customFields: Record<string, CustomFieldValue> = {};
    for (const key of allowed) {
      const id = customFieldIdOfKey(key);
      if (id === null) continue;
      const next = draft.fields.customFields[id];
      const previous = context.fields.customFields[id];
      if (next === undefined || next === null) continue;
      // Пустое значение не уходит даже при formula-always-send (A8-2): пустой
      // список/строка не проходят грамматику поля и дают 422 на поле, которое
      // человек не трогал.
      if (!isCustomFieldValueFilled(next)) continue;
      if (JSON.stringify(next) !== JSON.stringify(previous) || formulaKeys.has(key)) {
        customFields[id] = next;
      }
    }
    if (Object.keys(customFields).length > 0) fields.customFields = customFields;
    Object.assign(fields, letterFieldsInput(allowed, draft.fields.letter, context.fields.letter));
    if (Object.keys(fields).length > 0) form.fields = fields;
  }

  const timeSection = sections.find((s) => s.kind === 'time');
  if (timeSection?.kind === 'time') {
    const body = timeEntryBody(draft.time);
    const skip = timeSection.mode === 'if_empty' && context.spentMinutes > 0;
    if (body && !skip) form.time = body;
  }

  const resultSection = sections.some(
    (s) => s.kind === 'result' || s.kind === 'result_files' || s.kind === 'result_messages',
  );
  const hasRequiredResultMessages = sections.some(
    (s) => s.kind === 'result_messages' && s.required,
  );
  if (resultSection) {
    const text = sections.some((s) => s.kind === 'result')
      ? draft.resultText.trim()
      : (context.lastResult?.text ?? '');
    const messageIds = draftMessageIds(draft);
    const attachmentIds = draftAttachmentIds(draft);
    const fileIds = draftFileIds(draft);
    const previous = context.lastResult;
    const prevFileIds = previous?.fileIds ?? (previous?.files ?? []).map((file) => file.fileId);
    const changed =
      text !== (previous?.text ?? '') ||
      messageIds.length !== (previous?.messageIds.length ?? 0) ||
      messageIds.some((id) => !(previous?.messageIds ?? []).includes(id)) ||
      attachmentIds.length !== (previous?.attachmentIds.length ?? 0) ||
      attachmentIds.some((id) => !(previous?.attachmentIds ?? []).includes(id)) ||
      fileIds.length !== prevFileIds.length ||
      fileIds.some((id) => !prevFileIds.includes(id));
    // При обязательном разделе `result_messages` передаём `form.result` всегда, когда выбраны
    // сообщения — даже если их id совпали с прежней ревизией (W16-17, иначе сервер вернёт 422).
    if (changed || (hasRequiredResultMessages && messageIds.length > 0)) {
      form.result = {
        text,
        messageIds,
        attachmentIds,
        ...(fileIds.length > 0 || prevFileIds.length > 0 ? { fileIds } : {}),
      };
    }
  }

  // Регистрация (#55, Р1): ввод хоста уходит целиком — номер выдаёт сервер.
  if (sections.some((s) => s.kind === 'registration') && draft.registration) {
    form.registration = draft.registration;
  }
  // Секции исходящего письма (#464): отправка по почте, иным способом и подтверждение подписи.
  if (sections.some((s) => s.kind === 'delivery_mail') && draft.deliveryMail) {
    form.deliveryMail = draft.deliveryMail;
  }
  if (sections.some((s) => s.kind === 'delivery_other') && draft.deliveryOther) {
    form.deliveryOther = draft.deliveryOther;
  }
  if (sections.some((s) => s.kind === 'confirm_actor') && draft.confirmActor) {
    form.confirmActor = draft.confirmActor;
  }
  // Разделы структуры проекта (#468, #38): передаём только те части (`folders` / `workOverrides`),
  // чьи секции реально включены в форму кнопки (синхронно с серверной проверкой `checkFormInput`).
  const allowFolders = sections.some(
    (s) => s.kind === 'project_composition' || s.kind === 'folder_tree_preview',
  );
  const allowWorks = sections.some((s) => s.kind === 'starter_works');
  if ((allowFolders || allowWorks) && draft.projectComposition) {
    const folders = allowFolders ? draft.projectComposition.folders : [];
    const workOverrides = allowWorks ? draft.projectComposition.workOverrides : undefined;
    if (folders.length > 0 || (workOverrides?.length ?? 0) > 0) {
      form.projectComposition = {
        folders,
        ...(workOverrides && workOverrides.length > 0 ? { workOverrides } : {}),
      };
    }
  }

  const commentSection = sections.find((s) => s.kind === 'comment');
  if (commentSection?.kind === 'comment' && draft.comment.trim()) {
    form.comment = draft.comment.trim();
  }

  return Object.keys(form).length > 0 ? { form } : {};
}

/** Поля письма окна (#463): уходят изменённые, ключи ввода — как у сервера. */
function letterFieldsInput(
  allowed: ReadonlySet<string>,
  next: LetterWindowFields | undefined,
  prev: LetterWindowFields | undefined,
): Partial<NonNullable<ExecuteTransitionBody['form']>['fields']> {
  if (!next) return {};
  const out: Record<string, unknown> = {};
  const changed = (a: unknown, b: unknown) => JSON.stringify(a) !== JSON.stringify(b);
  const resolution = next.resolution.trim();
  if (allowed.has('resolution') && changed(resolution, prev?.resolution ?? '')) {
    out.resolution = resolution || null;
  }
  if (allowed.has('executor') && changed(next.executorId, prev?.executorId ?? null)) {
    out.executorId = next.executorId;
  }
  if (
    allowed.has('addressee') &&
    next.addresseeId &&
    changed(next.addresseeId, prev?.addresseeId)
  ) {
    out.addresseeId = next.addresseeId;
  }
  if (allowed.has('project') && changed(next.projectId, prev?.projectId ?? null)) {
    out.projectId = next.projectId;
  }
  if (allowed.has('observers') && changed(next.observerIds, prev?.observerIds ?? [])) {
    out.observerIds = next.observerIds;
  }
  if (allowed.has('readers') && changed(next.readerIds, prev?.readerIds ?? [])) {
    out.readerIds = next.readerIds;
  }
  return out;
}

/** Возврат в статус со сбором (#434): кого снова пригласить в раунд. */
export function withPressReturn(
  body: ExecuteTransitionBody,
  pressReturnUserIds: readonly string[],
): ExecuteTransitionBody {
  return pressReturnUserIds.length > 0
    ? { ...body, form: { ...(body.form ?? {}), pressReturnUserIds: [...pressReturnUserIds] } }
    : body;
}
