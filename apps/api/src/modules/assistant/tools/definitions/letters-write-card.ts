import type {
  DictionaryItem,
  LetterConfirmActorInput,
  LetterDeliveryOtherInput,
  LetterRegistrationInput,
  Paginated,
} from '@nodus/contracts';

import { asRecord, clip, pageItems, str } from '../projections.js';
import type { ToolActionField, ToolContext } from '../tool-definition.js';
import {
  counterpartyName,
  field,
  fieldsOf,
  humanDate,
  projectLabel,
  shortId,
  userName,
} from './write-cards.js';

/** Поля формы письма, переданные в `letters.transition` (`form.fields`). */
export interface LetterTransitionFieldsInput {
  resolution?: string;
  executorId?: string;
  projectId?: string | null;
  observerIds?: readonly string[];
  readerIds?: readonly string[];
  addresseeId?: string;
  deadline?: string | null;
  customFields?: Record<string, unknown>;
}

/** Вход для сборки полей карточки подтверждения `letters.transition` (ADR-0048). */
export interface LetterTransitionCardInput {
  letterId: string;
  transitionId: string;
  letterLabel: string;
  transitionName: string;
  toStageName: string | null;
  resolution?: string;
  executorId?: string;
  deadline?: string | null;
  comment?: string;
  override?: boolean;
  reason?: string;
  fields?: LetterTransitionFieldsInput;
  registration?: LetterRegistrationInput;
  deliveryOther?: LetterDeliveryOtherInput;
  confirmActor?: LetterConfirmActorInput;
}

/**
 * Резолвит список UUID сотрудников в строку имён (до 8 имён + счётчик остатка).
 * Явно различает `undefined` (не менять) и `[]` (очистка состава / снятие доступа),
 * чтобы отзыв прав не скрывался от человека в карточке подтверждения (ADR-0048).
 */
async function resolveUserList(
  ctx: ToolContext,
  ids: readonly string[] | undefined,
): Promise<string | null> {
  if (ids === undefined) return null;
  if (ids.length === 0) return 'очистить список (снять доступ)';
  const shown = ids.slice(0, 8);
  const names = await Promise.all(
    shown.map(async (id) => (await userName(ctx, id)) ?? shortId(id)),
  );
  return ids.length > shown.length
    ? `${names.join(', ')} и ещё ${ids.length - shown.length}`
    : names.join(', ');
}

/**
 * Форматирует `customFields` письма для карточки подтверждения, включая явную
 * очистку (`null` / пустой массив `[]` — например, снятие согласующих/подписантов).
 */
function formatLetterCustomFields(values: Record<string, unknown> | undefined): string | null {
  if (!values) return null;
  const entries = Object.entries(values).filter(([, value]) => value !== undefined);
  if (entries.length === 0) return null;
  const shown = entries.slice(0, 8).map(([key, value]) => {
    if (value === null || value === '' || (Array.isArray(value) && value.length === 0)) {
      return `${key}: очистить`;
    }
    return `${key}: ${typeof value === 'string' ? clip(value, 120) : JSON.stringify(value)}`;
  });
  if (entries.length > 8) shown.push(`… и ещё ${entries.length - 8}`);
  return shown.join('; ');
}

/**
 * Резолвит подпись элемента справочника по id (для способа получения/отправки)
 * из пагинированного ответа `GET /dictionaries/:code/items`; при недоступности — короткий id.
 */
async function dictionaryItemName(ctx: ToolContext, code: string, id: string): Promise<string> {
  if (!ctx.read) return shortId(id);
  try {
    const raw = await ctx.read(`/dictionaries/${code}/items?limit=100&includeArchived=true`);
    for (const item of pageItems<DictionaryItem>(raw as Paginated<DictionaryItem>)) {
      const rec = asRecord(item);
      if (str(rec?.id) === id) return str(rec?.name) ?? shortId(id);
    }
  } catch {
    // При недоступности справочника карточка всё равно собирается с коротким id.
  }
  return shortId(id);
}

/**
 * Строит полную карточку подтверждения для `letters.transition` (ADR-0048):
 * каждый параметр, который уйдёт в `POST /letters/:id/transitions/:transitionId`,
 * виден человеку до нажатия «Выполнить». Критичные параметры доступа регистрации
 * (`адресат`, `проект`, `конфиденциально`, `атрибуты`) вынесены в отдельные поля,
 * чтобы длинная тема письма не могла обрезать их на лимите 600 знаков поля.
 */
export async function buildLetterTransitionCardFields(
  input: LetterTransitionCardInput,
  ctx: ToolContext,
): Promise<ToolActionField[]> {
  const f = input.fields;
  const reg = input.registration;
  const del = input.deliveryOther;
  const actor = input.confirmActor;

  const [
    executor,
    addressee,
    project,
    observers,
    readers,
    regCounterparty,
    regAddressee,
    regProject,
    regReceiptMethod,
    deliveryMethod,
    confirmActorName,
  ] = await Promise.all([
    input.executorId ? userName(ctx, input.executorId) : Promise.resolve(null),
    f?.addresseeId ? userName(ctx, f.addresseeId) : Promise.resolve(null),
    f?.projectId ? projectLabel(ctx, f.projectId) : Promise.resolve(null),
    resolveUserList(ctx, f?.observerIds),
    resolveUserList(ctx, f?.readerIds),
    reg ? counterpartyName(ctx, reg.counterpartyId) : Promise.resolve(null),
    reg ? userName(ctx, reg.addresseeId) : Promise.resolve(null),
    reg?.projectId ? projectLabel(ctx, reg.projectId) : Promise.resolve(null),
    reg ? dictionaryItemName(ctx, 'receipt-method', reg.receiptMethodId) : Promise.resolve(null),
    del ? dictionaryItemName(ctx, 'delivery-method', del.sendMethodId) : Promise.resolve(null),
    actor?.actorUserId ? userName(ctx, actor.actorUserId) : Promise.resolve(null),
  ]);

  const projectValue =
    f?.projectId === null ? 'снять привязку к проекту' : (project ?? f?.projectId);
  const deadlineValue =
    input.deadline === null ? 'снять срок' : humanDate(input.deadline ?? undefined);
  const regSummary = reg
    ? [
        `корреспондент: ${regCounterparty ?? shortId(reg.counterpartyId)}`,
        `вх. №${reg.theirNumber} от ${reg.theirDate}`,
        `тема: «${clip(reg.subject, 160)}»`,
        `получение: ${regReceiptMethod}`,
        reg.responseDeadline ? `срок ответа: ${reg.responseDeadline}` : null,
        reg.signerId ? `подписант: id ${shortId(reg.signerId)}` : null,
        reg.replyToLetterId ? `ответ на письмо: id ${shortId(reg.replyToLetterId)}` : null,
        reg.attachedRefs?.length ? `приложенных писем: ${reg.attachedRefs.length}` : null,
      ]
        .filter(Boolean)
        .join('; ')
    : null;
  const deliveryOtherSummary = del
    ? [
        `способ: ${deliveryMethod}`,
        `дата: ${del.sentAt}`,
        del.note ? `примечание: ${del.note}` : null,
      ]
        .filter(Boolean)
        .join('; ')
    : null;
  const confirmActorSummary = actor
    ? [
        `способ: ${actor.method === 'paper' ? 'на бумаге' : actor.method}`,
        actor.actorUserId ? `подписант: ${confirmActorName ?? shortId(actor.actorUserId)}` : null,
      ]
        .filter(Boolean)
        .join('; ')
    : null;

  return fieldsOf([
    field('Письмо', input.letterLabel),
    field('Действие', input.transitionName),
    field('Новая стадия', input.toStageName),
    field('Резолюция / поручение', input.resolution),
    field('Исполнитель', executor ?? input.executorId),
    field('Адресат', addressee ?? f?.addresseeId),
    field('Проект', projectValue),
    field('Наблюдатели (доступ)', observers),
    field('Читатели (доступ)', readers),
    field('Срок', deadlineValue),
    field('Атрибуты', formatLetterCustomFields(f?.customFields)),
    field('Регистрация письма', regSummary),
    field('Адресат (регистрация)', reg ? (regAddressee ?? shortId(reg.addresseeId)) : null),
    field(
      'Проект (регистрация)',
      reg ? (reg.projectId ? (regProject ?? shortId(reg.projectId)) : 'без проекта') : null,
    ),
    field(
      'Конфиденциально (регистрация)',
      reg && reg.confidential !== undefined ? (reg.confidential ? 'да' : 'нет') : null,
    ),
    field('Атрибуты (регистрация)', formatLetterCustomFields(reg?.customFields)),
    field('Отправка иным способом', deliveryOtherSummary),
    field('Подтверждение подписания', confirmActorSummary),
    field('Комментарий', input.comment),
    field('Обход гейта', input.override ? (input.reason ?? 'да') : input.reason),
  ]);
}
