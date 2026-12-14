import { z } from 'zod';

import { contactRefSchema, counterpartyRefSchema } from '../counterparties/counterparty.schemas.js';
import { customFieldRefSchema } from '../custom-fields/custom-field-refs.js';
import { customFieldFormulasSchema } from '../custom-fields/formula-api.schemas.js';
import { customFieldValuesSchema } from '../custom-fields/custom-field-values.js';
import { userRefSchema } from '../directory/user-ref.schema.js';
import { projectRefSchema } from '../projects/project.schemas.js';
import { taskStageSchema } from '../tasks/task.schemas.js';
import { pressRoundViewSchema } from '../workflows/press.js';
import { letterDirectionSchema, processTypeRefSchema } from '../workflows/process-type.schemas.js';
import { pinnedCardTabsSchema } from '../views/card-tabs.schemas.js';
import { letterSentEmailsSchema, letterSignMethodSchema } from './outgoing-constants.js';

/**
 * Контракты модуля корреспонденции (#55, ADR-0027): письмо — сущность
 * модуля `correspondence` на движке «Процессы» (категория `letter`): тип
 * процесса, стадия маршрута, кнопки и окна переходов — общие с задачами.
 * Регистрация — кнопка маршрута с окном «Регистрация» и номером серии
 * «Вх-ГГГГ/N» (`letter-registration.schemas.ts`); резолюция, поручения,
 * связи и конфиденциальность — #461/#463.
 */

/** Вкладка списка: «Новые» (незарегистрированные входящие, только
 *  `correspondence.register`), «Входящие», «Исходящие». */
export const letterBoxSchema = z.enum(['new', 'incoming', 'outgoing']);
export type LetterBox = z.infer<typeof letterBoxSchema>;

/** Как письмо попало в систему: создано вручную (скан бумаги) или пришло
 *  почтой (#56). Способ поступления для реестра — справочник `receipt-method`. */
export const letterSourceSchema = z.enum(['manual', 'mail']);
export type LetterSource = z.infer<typeof letterSourceSchema>;

/** Роль файла письма (Р8): главный документ (скан, PDF письма) — один,
 *  тело письма почты (HTML/текст) — одно, PDF-копия тела («Основной документ
 *  письма» #56: системный кандидат, рождается конвертацией Gotenberg, роль
 *  неизменна — главным становится де-факто, когда `main` не выбран),
 *  приложения, исходник (.eml, #56). */
export const letterAttachmentRoleSchema = z.enum([
  'main',
  'body',
  'body_pdf',
  'attachment',
  'source',
  'signed_scan',
]);
export type LetterAttachmentRole = z.infer<typeof letterAttachmentRoleSchema>;

export const letterAttachmentSchema = z.object({
  id: z.uuid(),
  /** Файл модуля files (сессия просмотра, PDF-копия, подпись ссылки). */
  fileId: z.uuid(),
  role: letterAttachmentRoleSchema,
  name: z.string().min(1),
  mime: z.string().min(1),
  size: z.number().int().min(0),
  /** Content-ID MIME-части (#56): связывает inline-картинку HTML-тела с
   *  вложением (cid: резолв на показе); null — обычное вложение. */
  contentId: z.string().min(1).nullable(),
  /** Inline-часть письма (картинка в HTML-теле): из блока «Файлы» скрыта. */
  inline: z.boolean(),
  /** Подписанная ссылка содержимого (выдаётся только после проверки
   *  видимости письма). */
  url: z.string().min(1),
  /** PDF-копия офисного документа (конвейер производных); null — не готова
   *  или не офис. */
  pdfUrl: z.string().nullable(),
  /** Маршрут просмотрщика — серверная классификация (mime клиента не доверяем). */
  previewKind: z.enum(['office', 'pdf', 'image', 'video', 'file']),
});
export type LetterAttachment = z.infer<typeof letterAttachmentSchema>;

/** Что показывает вкладка «Тело» (Р8): главный документ во вьювере, иначе
 *  тело почты (HTML — песочница, text/plain — текст), иначе пусто. */
/** Что показывает вкладка «Письмо»: документ во вьювере, иначе пусто.
 *  Текст письма существует в продукте ТОЛЬКО PDF-копией — HTML/текстовые
 *  варианты тела убраны (вердикт владельца 28.10: «текст письма только pdf
 *  всегда», «Основной документ письма» #56). */
export const letterBodySchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('document'), attachmentId: z.uuid() }),
  z.object({ kind: z.literal('none') }),
]);
export type LetterBody = z.infer<typeof letterBodySchema>;

/** Короткая ссылка на письмо (беседы чата писем, превью ссылок): у
 *  незарегистрированного номера нет, у бумажного скана может не быть темы. */
export const letterRefSchema = z.object({
  id: z.uuid(),
  regNumber: z.string().nullable(),
  subject: z.string().nullable(),
  /** Тип письма (иконка и цвет) для отображения в списке чатов (#1408). */
  type: processTypeRefSchema.optional(),
  /** Название контрагента письма (для списка писем в мессенджере проекта, #1510). */
  counterpartyName: z.string().nullable().optional(),
  /** Срок ответа по письму YYYY-MM-DD (для списка писем в мессенджере проекта, #1510). */
  responseDeadline: z.string().nullable().optional(),
  /** Название текущей стадии письма (для списка писем в мессенджере проекта, #1510). */
  stageName: z.string().nullable().optional(),
});
export type LetterRef = z.infer<typeof letterRefSchema>;

/** Вид связи писем (#461, Р1): «ответ на» (авто по почтовой цепочке или
 *  ручная канцелярией) и «вложено в» (матрёшка: письмо физически лежит в
 *  конверте другого). Виды независимы — матрёшка может быть и ответом. */
export const letterRelationKindSchema = z.enum(['reply_to', 'nested_in']);
export type LetterRelationKind = z.infer<typeof letterRelationKindSchema>;

/** Действие над связью (событие `letter_relations_changed`, история). */
export const letterRelationActionSchema = z.enum(['linked', 'unlinked', 'replaced']);
export type LetterRelationAction = z.infer<typeof letterRelationActionSchema>;

/** Строка «приложенных писем» в карточке (#461, Р3): № листа, организация
 *  (контрагент справочника — единственный источник, вердикт владельца
 *  05.11.2026) и дата. Вложения-файлы сюда не входят — это реестр вложенных
 *  ДОКУМЕНТОВ письма. */
export const letterAttachedRefSchema = z.object({
  id: z.uuid(),
  number: z.string().min(1),
  counterparty: counterpartyRefSchema,
  date: z.iso.date().nullable(),
});
export type LetterAttachedRef = z.infer<typeof letterAttachedRefSchema>;

/** Узел дерева «ёлочки» (#461, Р2): письмо и его дети по обоим видам
 *  связей (ответы — reply_to на него, вложенные — nested_in на него).
 *  Невидимые зрителю узлы исключает сервер (поддерево скрытого
 *  промежуточного узла не всплывает). */
export interface LetterTreeNode {
  id: string;
  regNumber: string | null;
  theirNumber: string | null;
  subject: string | null;
  direction: 'incoming' | 'outgoing';
  systemState: z.infer<typeof taskStageSchema>['systemState'];
  confidential: boolean;
  /** Связь узла с родителем (id — для «Снять», вид — для «Заменить»);
   *  у корня дерева null. */
  relationId: string | null;
  relationKind: LetterRelationKind | null;
  children: LetterTreeNode[];
}

export const letterTreeNodeSchema: z.ZodType<LetterTreeNode> = z.lazy(() =>
  z.object({
    id: z.uuid(),
    regNumber: z.string().nullable(),
    theirNumber: z.string().nullable(),
    subject: z.string().nullable(),
    direction: letterDirectionSchema,
    systemState: taskStageSchema.shape.systemState,
    confidential: z.boolean(),
    relationId: z.uuid().nullable(),
    relationKind: letterRelationKindSchema.nullable(),
    children: z.array(letterTreeNodeSchema),
  }),
);

/** `GET /letters/:id/tree` (#461, Р2): корень — запрошенное письмо,
 *  `truncated` — дерево обрезано капом глубины/узлов («показаны не все»). */
export const letterTreeResponseSchema = z.object({
  root: letterTreeNodeSchema,
  truncated: z.boolean(),
});
export type LetterTreeResponse = z.infer<typeof letterTreeResponseSchema>;

/** Элемент справочника способов поступления (`receipt-method`, Р14). */
export const receiptMethodRefSchema = z.object({
  id: z.uuid(),
  name: z.string().min(1),
});
export type ReceiptMethodRef = z.infer<typeof receiptMethodRefSchema>;

export const letterListItemSchema = z.object({
  id: z.uuid(),
  /** Тип процесса письма («Входящее письмо», «Исходящее письмо»). */
  typeId: z.uuid(),
  direction: letterDirectionSchema,
  /** Стадия маршрута типа (чип статуса). */
  stage: taskStageSchema,
  /** «Вх-2026/118»; null — не зарегистрировано. */
  regNumber: z.string().nullable(),
  /** Дата регистрации (ISO-дата часового пояса компании). */
  regDate: z.iso.date().nullable(),
  registeredAt: z.iso.datetime().nullable(),
  /** Поступило в систему (почта — время приёма, вручную — создания). */
  receivedAt: z.iso.datetime(),
  source: letterSourceSchema,
  /** Отправитель почтового конверта (#56, Р9): строка очереди «Новые»
   *  показывает «Имя <адрес>»; у ручного письма — null («внесено вручную»). */
  mailFromName: z.string().nullable(),
  mailFromAddress: z.string().min(3).nullable(),
  /** Тема: у почты — из письма, у бумажного скана до регистрации — пусто. */
  subject: z.string().nullable(),
  /** Корреспондент — ссылка на справочник контрагентов (I15); до
   *  регистрации может быть пусто. */
  counterparty: counterpartyRefSchema.nullable(),
  /** № и дата документа корреспондента. */
  theirNumber: z.string().nullable(),
  theirDate: z.iso.date().nullable(),
  receiptMethod: receiptMethodRefSchema.nullable(),
  project: projectRefSchema.nullable(),
  addressee: userRefSchema.nullable(),
  /** Исполнитель письма (#463): кому руководитель поручил расписать
   *  поручения; null — резолюции «На исполнение» ещё не было. */
  executor: userRefSchema.nullable(),
  /** Расписавший (#463): кто наложил резолюцию — закрывает только он. */
  resolver: userRefSchema.nullable(),
  /** Срок ответа (ISO-дата); по умолчанию не ставится. */
  responseDeadline: z.iso.date().nullable(),
  /** Авто-связь «ответ на» по почтовой цепочке (#56, Р5): предок-исходящее
   *  (registered) или null. */
  replyTo: letterRefSchema.nullable(),
  /** Файлов письма (без исходника .eml). */
  attachmentCount: z.number().int().min(0),
  /** Личный признак «я открывал» (редизайн #56): гаснет в списке «Новые»
   *  после POST /letters/:id/view; в карточке всегда true. */
  viewed: z.boolean(),
  /** «Конфиденциально» (#461, Р4): письмо, его чат, файлы и поручения видят
   *  только участники (и держатели `correspondence.view_confidential`).
   *  Строка в списках есть только у видящих — бейдж не оракул. */
  confidential: z.boolean(),
  /** Атрибуты строки списка (#632, Р9): значения, имена ссылок и формульное
   *  состояние — колонки видов показывают их без отдельных запросов. */
  customFields: customFieldValuesSchema.optional(),
  customFieldRefs: z.array(customFieldRefSchema).optional(),
  customFieldFormulas: customFieldFormulasSchema.optional(),
  /** Автор письма (для исходящих — кто создал черновик, #464). */
  author: userRefSchema.nullable().optional(),
  /** Кто и как подписал исходящее (#464). */
  signedBy: userRefSchema.nullable().optional(),
  signedAt: z.iso.datetime().nullable().optional(),
  signMethod: letterSignMethodSchema.nullable().optional(),
  /** Дата и способ отправки исходящего (#464). */
  sentAt: z.iso.datetime().nullable().optional(),
  sendMethod: receiptMethodRefSchema.nullable().optional(),
  /** Зарегистрированные не-аннулированные ответы на входящее (#464, #465). */
  replies: z.array(letterRefSchema).optional(),
  /** «Требует моего действия» (#465): метка строки и сортировка сверху. */
  requiresMyAction: z.boolean().optional(),
  /** «Новое в чате» (#465): есть непрочитанные сообщения в беседе письма. */
  hasUnreadChat: z.boolean().optional(),
  /** Поручения письма: всего, завершено и сумма часов в минутах (#465). */
  assignmentsTotal: z.number().int().min(0).optional(),
  assignmentsClosed: z.number().int().min(0).optional(),
  spentMinutes: z.number().int().min(0).optional(),
  /** Причина закрытия без регистрации / отмены / аннулирования (#464, #465). */
  closedReason: z.string().nullable().optional(),
});
export type LetterListItem = z.infer<typeof letterListItemSchema>;

/** Что может текущий сотрудник с письмом (сервер — истина, I8; веб прячет
 *  недоступное): правка регистрационных данных (В3), удаление спама из
 *  «Новых» (Р12), «Присоединиться к обсуждению» (Р10). */
export const letterAccessSchema = z.object({
  canEdit: z.boolean(),
  canDeleteSpam: z.boolean(),
  canJoin: z.boolean(),
  /** Участник чата письма (адресат или присоединившийся). */
  isParticipant: z.boolean(),
  /** Можно загружать, удалять и править файлы письма (черновик исходящего, #464). */
  canEditFiles: z.boolean().optional(),
  /** Канцелярия может приложить скан бумажной подписи после регистрации (#464). */
  canUploadSignedScan: z.boolean().optional(),
  /** Можно создать ответное исходящее на это входящее (#464). */
  canReply: z.boolean().optional(),
  /** Можно приглашать коллег в обсуждение (канцелярия или автор черновика, #464). */
  canInvite: z.boolean().optional(),
});
export type LetterAccess = z.infer<typeof letterAccessSchema>;

/** Почтовые реквизиты письма (заголовки конверта, #56); null — вручную. */
export const letterMailInfoSchema = z.object({
  fromAddress: z.string().min(3),
  fromName: z.string().nullable(),
  /** Message-ID конверта (дедуп и связи цепочки); null — письмо без него. */
  messageId: z.string().nullable(),
  /** Письмо не разобрано целиком — реквизиты и файлы неполные (битое
   *  письмо не блокирует очередь — анти-яд). */
  parseIssue: z.boolean(),
  /** Часть письма не сохранена (исходник сверх потолка, вложения сверх
   *  лимита) — карточка помечает. */
  storageIncomplete: z.boolean(),
  /** PDF-копия тела не создана (конвертер недоступен/отказал после ретраев —
   *  «Основной документ письма» #56): кандидат «текст-PDF» недоступен, текст
   *  читается вкладкой «Текст письма». */
  bodyPdfIssue: z.boolean(),
});
export type LetterMailInfo = z.infer<typeof letterMailInfoSchema>;

/** Подстановка контрагента по адресу отправителя (Р6, В2): ровно один
 *  активный контакт справочника с таким адресом; подписант — этот контакт. */
export const letterCounterpartySuggestionSchema = z.object({
  counterpartyId: z.uuid(),
  signerId: z.uuid(),
});
export type LetterCounterpartySuggestion = z.infer<typeof letterCounterpartySuggestionSchema>;

export const letterDetailSchema = letterListItemSchema.extend({
  type: processTypeRefSchema,
  /** Подписант — контакт корреспондента. */
  signer: contactRefSchema.nullable(),
  registrar: userRefSchema.nullable(),
  /** Почтовые реквизиты (#56); null — бумажное письмо, внесённое вручную. */
  mail: letterMailInfoSchema.nullable(),
  /** Нечёткая подсказка связи (тема «на № N от ДД.ММ.ГГГГ», Р5): приходит,
   *  только если авто-связи по цепочке нет; регистратор подтверждает
   *  галочкой в форме. */
  replySuggestion: letterRefSchema.nullable(),
  /** Контрагент и подписант по адресу отправителя (Р6, В2); null — адреса
   *  нет в справочнике или совпадений несколько. */
  counterpartySuggestion: letterCounterpartySuggestionSchema.nullable(),
  attachments: z.array(letterAttachmentSchema),
  body: letterBodySchema,
  /** Атрибуты области `letter`, привязанные к типу (ADR-0029). */
  customFields: customFieldValuesSchema,
  customFieldRefs: z.array(customFieldRefSchema),
  /** Формульные ячейки (#632): своя/типовая формула и ошибка (производное). */
  customFieldFormulas: customFieldFormulasSchema.optional(),
  /** Строки «приложенных писем» (#461, Р3): № + организация + дата. */
  attachedRefs: z.array(letterAttachedRefSchema),
  /** Канцелярия правит связи (#461, Р1а, В2): «Добавить/Заменить/Снять». */
  canManageRelations: z.boolean(),
  access: letterAccessSchema,
  /** Текст резолюции (#463) — реквизит письма. */
  resolution: z.string().nullable(),
  /** Когда расписавший наложил резолюцию (подпись под текстом); null — нет. */
  resolvedAt: z.iso.datetime().nullable(),
  /** Наблюдатели письма (#463): видят письмо и его чат, кнопок не ждут. */
  observers: z.array(userRefSchema),
  /** Получатели ознакомления (#463): жмут «Ознакомлен». */
  readers: z.array(userRefSchema),
  /** От кого сейчас ждут кнопку (#463, ADR-0026): та же проекция, что у
   *  «требует моего действия» журнала и счётчика (#465). */
  awaiting: z.array(userRefSchema),
  /** Текущий раунд коллективной кнопки (#463, «Ознакомлен»); null — сбора нет. */
  press: pressRoundViewSchema.nullable(),
  /** Проект письма только для чтения: из письма уже созданы поручения (#463). */
  projectLocked: z.boolean(),
  /** Кому отправлено исходящее по почте (#464). */
  sentToEmails: letterSentEmailsSchema.nullable().optional(),
  /** Примечание к отправке «Отправлено иначе» (#464). */
  sendNote: z.string().nullable().optional(),
  /** Последняя ошибка отправки по почте (показывается после отката, #464). */
  sendError: z.string().nullable().optional(),
  /** Готова ли отправка по почте на сервере (флаг + SMTP, #464). */
  mailSendConfigured: z.boolean().optional(),
  /** Значение компании «Подписанты исходящих» для предзаполнения окон (#464). */
  defaultSigners: z.array(userRefSchema).optional(),
  /** Закреплённые типом письма вкладки карточки (отфильтрованы сервером по правам, #637). */
  defaultTabs: pinnedCardTabsSchema.optional(),
});
export type LetterDetail = z.infer<typeof letterDetailSchema>;

/** Поручение письма (#463): задача, созданная кнопкой письма (происхождение
 *  `record_origins`). Список — только задачи, которые смотрящий видит в
 *  карточке задачи; сумма часов — по ним же. */
export const letterAssignmentSchema = z.object({
  taskId: z.uuid(),
  number: z.number().int(),
  title: z.string(),
  stage: taskStageSchema,
  /** Итог итогового статуса; null — поручение ещё в работе. */
  outcome: z.enum(['success', 'cancelled', 'rejected']).nullable(),
  assignee: userRefSchema.nullable(),
  deadline: z.iso.datetime().nullable(),
  spentMinutes: z.number().int().min(0),
  /** Своё время и время всех подзадач. */
  spentWithSubtasks: z.number().int().min(0),
  hasResult: z.boolean(),
});
export type LetterAssignment = z.infer<typeof letterAssignmentSchema>;

/** `GET /letters/:id/assignments`: поручения и итог блока «Поручения». */
export const letterAssignmentsSchema = z.object({
  items: z.array(letterAssignmentSchema),
  /** Сколько поручений с итогом (любым) из видимых. */
  closed: z.number().int().min(0),
  /** Сумма часов видимых поручений вместе с подзадачами, минуты. */
  spentMinutes: z.number().int().min(0),
});
export type LetterAssignments = z.infer<typeof letterAssignmentsSchema>;
