import type {
  EffectiveSection,
  TransitionBlockReason,
  WorkflowTransition,
  WorkflowValidatorDto,
} from '@nodus/contracts';
import {
  canEditWindowField,
  canFixGateReason,
  customFieldIdOfKey,
  isCustomFieldValueFilled,
} from '@nodus/contracts';

import {
  timeEntryBody,
  timeEntryError,
  type TimeEntryError,
} from '../../tasks/time-entry-fields.js';
import { draftFileIds, draftMessageIds, type WindowDraft } from './use-window-draft.js';
import type { TransitionWindowContext } from './window-context.js';

/** Строка живого списка условий окна: ✓/✗, исправимость окном и живые детали (#1441). */
export interface WindowConditionLine {
  validator: WorkflowValidatorDto;
  ok: boolean;
  /** Окно этого актора может исправить (иначе — внешний блокер внизу окна). */
  fixable: boolean;
  /** Сопоставленная причина из `blockedBy` (учитывает дубли `records`/`formula`). */
  reason?: TransitionBlockReason;
  /** Живой список незаполненных ключей полей для `fields_required`. */
  missingFields?: string[];
  /** Живое число прикреплённых файлов итога для `result_files`. */
  attachmentCount?: number;
}

/** Сопоставляет валидатору его причину из `blockedBy`, избегая склейки дублей `records`/`formula` (#1441). */
function takeReasonFor(
  blockedBy: readonly TransitionBlockReason[],
  validator: WorkflowValidatorDto,
  used: Set<number>,
): TransitionBlockReason | undefined {
  const title = 'title' in validator ? validator.title : undefined;
  if (title !== undefined) {
    const exactIndex = blockedBy.findIndex(
      (reason, idx) => !used.has(idx) && reason.kind === validator.kind && reason.title === title,
    );
    if (exactIndex !== -1) {
      used.add(exactIndex);
      return blockedBy[exactIndex];
    }
    // Если у валидатора есть собственный title, не перехватываем чужую причину с другим title.
    const untitledIndex = blockedBy.findIndex(
      (reason, idx) =>
        !used.has(idx) && reason.kind === validator.kind && reason.title === undefined,
    );
    if (untitledIndex === -1) return undefined;
    used.add(untitledIndex);
    return blockedBy[untitledIndex];
  }
  const index = blockedBy.findIndex(
    (reason, idx) => !used.has(idx) && reason.kind === validator.kind,
  );
  if (index === -1) return undefined;
  used.add(index);
  return blockedBy[index];
}

/** Проверяет, заполнено ли конкретное поле черновика окна перехода. */
function isFieldFilled(
  field: string,
  draft: WindowDraft,
  activeCustomFieldIds: ReadonlySet<string>,
  serverMissingFields?: ReadonlySet<string>,
): boolean {
  switch (field) {
    case 'description':
      return draft.fields.description.trim().length > 0;
    case 'deadline':
      return draft.fields.deadline !== null;
    case 'endDate':
      return Boolean(draft.fields.endDate);
    case 'assignee':
      return draft.fields.assigneeId !== null;
    case 'plannedMinutes':
      return draft.fields.plannedMinutes !== null;
    // Поля резолюции письма (#463, #465): проверяем значения `draft.fields.letter`,
    // чтобы окно «На исполнение» / «Ознакомить» не показывало ложную галочку при пустых полях.
    case 'resolution':
      return (draft.fields.letter?.resolution ?? '').trim().length > 0;
    case 'executor':
      return (draft.fields.letter?.executorId ?? null) !== null;
    case 'addressee':
      return (draft.fields.letter?.addresseeId ?? null) !== null;
    case 'project':
      return (draft.fields.letter?.projectId ?? null) !== null;
    case 'readers':
      return (draft.fields.letter?.readerIds.length ?? 0) > 0;
    default: {
      // Поле процесса (#431, Р7, W16-15): архивное/неизвестное определение не блокирует —
      // гейт на сервере пропускает неактивные поля; если же сервер явно вернул ключ в reason.fields
      // (например, пока каталог определений грузится), проверяем его значение в черновике.
      const id = customFieldIdOfKey(field);
      if (id === null) return true;
      if (!activeCustomFieldIds.has(id) && !serverMissingFields?.has(field)) return true;
      return isCustomFieldValueFilled(draft.fields.customFields[id]);
    }
  }
}

/** Возвращает незаполненные поля из списка `fields` по текущему черновику окна. */
function missingFieldKeys(
  fields: readonly string[],
  draft: WindowDraft,
  activeCustomFieldIds: ReadonlySet<string>,
  serverMissingFields?: ReadonlySet<string>,
): string[] {
  return fields.filter(
    (field) => !isFieldFilled(field, draft, activeCustomFieldIds, serverMissingFields),
  );
}

/**
 * Живой список условий кнопки (✓/✗): гейты пересчитываются по черновику,
 * неисправимые в окне (подзадачи, чек-лист) — по ответу сервера. Одна
 * грамматика с сервером (`gateFixableBy`), но точное «отмечено в разделе
 * сообщений» держит окно.
 */
export function windowConditionLines({
  transition,
  context,
  draft,
  attachmentCount,
  resultTextEdited = false,
}: {
  transition: Pick<WorkflowTransition, 'validators' | 'blockedBy'>;
  context: TransitionWindowContext;
  draft: WindowDraft;
  attachmentCount: number;
  /** Признак ручной правки поля «Итог работы» (очистка текста не должна маскироваться `carried`, #2090). */
  resultTextEdited?: boolean;
}): WindowConditionLine[] {
  const usedReasons = new Set<number>();
  const activeCustomFieldIds = new Set(context.customFieldDefinitions.map((def) => def.id));
  return transition.validators.map((validator) => {
    const reason = takeReasonFor(transition.blockedBy, validator, usedReasons);
    switch (validator.kind) {
      case 'no_open_subtasks':
      case 'checklist_complete':
        return {
          validator,
          ok: reason === undefined,
          fixable: false,
          ...(reason ? { reason } : {}),
        };
      case 'fields_required': {
        // Всегда проверяем полный список `validator.fields` (W16-16): очистка ранее
        // заполненного обязательного поля в окне должна снимать галочку до отправки.
        const serverMissingFields = reason?.fields ? new Set(reason.fields) : undefined;
        const missing = missingFieldKeys(
          validator.fields,
          draft,
          activeCustomFieldIds,
          serverMissingFields,
        );
        const checkKeys = missing.length > 0 ? missing : validator.fields;
        return {
          validator,
          ok: missing.length === 0,
          fixable:
            checkKeys.length > 0
              ? checkKeys.every((key) => canEditWindowField(key, context.access))
              : context.access.canEdit,
          ...(reason ? { reason } : {}),
          missingFields: missing,
        };
      }
      case 'time_logged':
        return {
          validator,
          ok: context.spentMinutes > 0 || timeEntryBody(draft.time) !== null,
          fixable: context.access.canLogTime,
          ...(reason ? { reason } : {}),
        };
      case 'result_present': {
        // `draft.resultText` инициализируется из `context.lastResult?.text ?? ''` (#1441)
        // либо из сообщения чата (#2090). Если пользователь вручную очистил текст при отсутствии
        // файлов, старое чисто текстовое `carried`-сообщение не должно оставлять галочку зелёной.
        const hasFiles = attachmentCount > 0 || draftFileIds(draft).length > 0;
        const hasUntouchedChatResult = !resultTextEdited && draftMessageIds(draft).length > 0;
        return {
          validator,
          ok: draft.resultText.trim().length > 0 || hasFiles || hasUntouchedChatResult,
          fixable: context.access.canCheck,
          ...(reason ? { reason } : {}),
        };
      }
      case 'result_files':
        return {
          validator,
          ok: attachmentCount >= validator.min,
          fixable: context.access.canCheck,
          ...(reason ? { reason } : {}),
          attachmentCount,
        };
      // Общая выборка и формула (#635): окно их не чинит (чинится снаружи —
      // принять записи или обойти с причиной), состояние — из blockedBy.
      // Исключение: гейт «У письма указан проект» (`subject: project`, пустой `where`)
      // закрывается выбором проекта прямо в открытом окне (`draft.fields.letter.projectId`).
      case 'records':
        if (
          validator.query.subject.kind === 'project' &&
          validator.query.where.length === 0 &&
          validator.query.quantifier === 'any' &&
          draft.fields.letter !== undefined
        ) {
          return {
            validator,
            ok: Boolean(draft.fields.letter.projectId),
            fixable: context.access.canEdit,
            ...(reason ? { reason } : {}),
          };
        }
        return {
          validator,
          ok: reason === undefined,
          fixable: false,
          ...(reason ? { reason } : {}),
        };
      case 'formula':
        return {
          validator,
          ok: reason === undefined,
          fixable: false,
          ...(reason ? { reason } : {}),
        };
    }
  });
}

/**
 * Причина, по которой ввод раздела «Трудозатраты» не станет записью
 * (#866, AUD-009): формат или предел 24 часа. Режим `if_empty` при уже
 * списанном времени раздел не учитывает — как и тело запроса.
 */
export function timeSectionIssue(
  section: Extract<EffectiveSection, { kind: 'time' }>,
  draft: WindowDraft,
  spentMinutes: number,
): TimeEntryError | null {
  if (section.mode === 'if_empty' && spentMinutes > 0) return null;
  return timeEntryError(draft.time);
}

/** Главная кнопка окна активна: все условия ✓ и обязательные разделы заполнены. */
export function windowCanSubmit({
  sections,
  lines,
  draft,
  spentMinutes = 0,
}: {
  sections: readonly EffectiveSection[];
  lines: readonly WindowConditionLine[];
  draft: WindowDraft;
  /** Уже списанные минуты: для `if_empty` раздел «Трудозатраты» не обязателен. */
  spentMinutes?: number;
}): boolean {
  if (!lines.every((line) => line.ok)) return false;
  for (const section of sections) {
    if (section.kind === 'time' && timeSectionIssue(section, draft, spentMinutes) !== null) {
      return false;
    }
    if (section.kind === 'comment' && section.required && !draft.comment.trim()) return false;
    // Регистрация письма кнопку НЕ блокирует (вердикт владельца 28.10):
    // попытка с пропусками уходит на сервер, 422 возвращается в окно и
    // красит рамки незаполненных — мёртвая кнопка и текстовые списки убраны.
    if (section.kind === 'delivery_mail' && draft.deliveryMail === null) return false;
    if (section.kind === 'delivery_other' && draft.deliveryOther === null) return false;
    if (section.kind === 'confirm_actor' && draft.confirmActor === null) return false;
    if (
      section.kind === 'project_composition' &&
      draft.projectCompositionMeta?.hasMissingRowFields
    ) {
      return false;
    }
    if (
      section.kind === 'starter_works' &&
      draft.projectCompositionMeta?.hasIncompleteStarterWorks !== false
    ) {
      return false;
    }
  }
  return true;
}

/** id сообщений, по которым окно считает файлы (для гейта result_files). */
export function resultMessageIdsOf(draft: WindowDraft): string[] {
  return draftMessageIds(draft);
}

/** Исправима ли причина блокировки этим актором (для маршрутизации). */
export function canFixReason(
  reason: TransitionBlockReason,
  access: TransitionWindowContext['access'],
): boolean {
  return canFixGateReason(reason, access);
}
