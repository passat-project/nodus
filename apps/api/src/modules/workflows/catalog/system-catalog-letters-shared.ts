import {
  DEFAULT_GATE_OVERRIDE,
  Permission,
  type ConditionQuantifier,
  type ConditionSubject,
  type CustomFieldKey,
  type StepFieldWrite,
  type TransitionForm,
  type TransitionWindowFieldKey,
  type WorkflowActorRole,
  type WorkflowCondition,
  type WorkflowFieldKey,
  type WorkflowValidator,
} from '@nodus/contracts';

import type { CatalogCondition, CatalogStage, CatalogStep } from './system-catalog.js';

/**
 * Словарь каталога писем (#55 → #463): стадии, условия «кто жмёт», окна,
 * гейты, шаги и ссылки по кодам. Им пользуются маршруты входящего,
 * информационного и исходящего письма (`system-catalog-letters.ts`); вынесен
 * отдельным модулем, чтобы файл маршрутов держался в лимите размера (I5) и не
 * заводил вторую копию словаря. Коды стадий стабильны: на них ссылаются шаги,
 * правила и проверки каталога.
 */

/** Право канцелярии: регистрация, отмены и закрытие «Нового». */
export const registerPermission = {
  kind: 'permission',
  permission: Permission.CORRESPONDENCE_REGISTER,
} as const;

/** Служебные кнопки правил (#463): человеку они не нужны — их жмёт автоматика,
 *  обходя условия «кто»; условие держит кнопку у настройщика маршрута. */
export const catalogAdmin: WorkflowCondition = {
  kind: 'permission',
  permission: Permission.WORKFLOW_MANAGE,
};

/** Ссылки по кодам (#463): шаблон «Поручение» и тип входящего письма. */
export const TEMPLATE = '@template:task.assignment/assignment';
export const INCOMING_TYPE_REF = '@type:letter-incoming';

/** Условие «кто жмёт» — роль письма из словаря категории (#463). */
export const role = (...roles: WorkflowActorRole[]): WorkflowCondition => ({
  kind: 'role_in',
  roles,
});

/** Условие «кто жмёт» — участник открытого сбора отметок текущей стадии (#464). */
export const pressParticipant: WorkflowCondition = { kind: 'press_participant' };

/** Окно «Поля» (#496): реквизиты письма и атрибуты `cf.<uuid>`, которые вводит нажавший. */
export const fieldsWindow = (...fields: TransitionWindowFieldKey[]): TransitionForm => ({
  enabled: true,
  sections: [{ kind: 'fields', fields }],
});

/** Окно «Отправить по почте» (#464). */
export const deliveryMailWindow = (): TransitionForm => ({
  enabled: true,
  sections: [{ kind: 'delivery_mail' }],
});

/** Окно «Отправлено иначе» (#464). */
export const deliveryOtherWindow = (): TransitionForm => ({
  enabled: true,
  sections: [{ kind: 'delivery_other' }],
});

/** Окно подтверждения подписи (#464). */
export const confirmActorWindow = (): TransitionForm => ({
  enabled: true,
  sections: [{ kind: 'confirm_actor' }],
});

/** Гейт «Заполнены поля»: без этих реквизитов кнопка не пускает. */
export const requireFields = (...fields: WorkflowFieldKey[]): WorkflowValidator => ({
  kind: 'fields_required',
  fields,
});

/** Гейт общей выборки (#635): «у записи есть проект», «есть поручение»,
 *  «есть зарегистрированный ответ» — без фильтров, квантор по смыслу. */
export const requireRecords = (
  title: string,
  subject: ConditionSubject,
  quantifier: ConditionQuantifier = 'any',
): WorkflowValidator => ({
  kind: 'records',
  title,
  query: { subject, where: [], quantifier },
  override: DEFAULT_GATE_OVERRIDE,
});

/** Шаг «Изменить поля» этой записи (письма). */
const writeFields = (...writes: StepFieldWrite[]): CatalogStep => ({
  kind: 'set_fields',
  target: { subject: { kind: 'self' } },
  writes,
});

/** «Расписавший = нажавший» (#463): шаг кнопки резолюции. */
export const RESOLVER_IS_ACTOR = writeFields({ field: 'resolver', value: { kind: 'actor' } });

/** Шаг «Уведомить» людей роли письма. */
export const notifyRoles = (roles: WorkflowActorRole[], text: string): CatalogStep => ({
  kind: 'notify',
  recipients: [{ kind: 'role', roles }],
  text: { kind: 'text', text },
});

/** Шаг «Уведомить» сотрудников из атрибута «Сотрудники» записи (#464). */
export const notifyField = (field: CustomFieldKey, text: string): CatalogStep => ({
  kind: 'notify',
  recipients: [{ kind: 'field', field }],
  text: { kind: 'text', text },
});

/** Стадия каталога: код, подпись, цвет и системная группа (+ итог/старт). */
const stage = (
  code: string,
  name: string,
  color: CatalogStage['color'],
  systemState: CatalogStage['systemState'],
  extra: Partial<CatalogStage> = {},
): CatalogStage => ({ code, name, color, systemState, ...extra });

/** Условие правила «это письмо в статусе …»: свой тип и своя стадия. */
export const letterAt = (code: string): CatalogCondition => ({
  kind: 'records',
  query: {
    subject: { kind: 'self' },
    where: [
      { kind: 'type_is', typeId: INCOMING_TYPE_REF },
      { kind: 'stage_is', stageId: `@stage:${code}` },
    ],
    quantifier: 'any',
  },
});

/** Окно регистрации: ввод реквизитов; номер выдаёт пост-действие. */
export const REGISTRATION_WINDOW: TransitionForm = {
  enabled: true,
  sections: [{ kind: 'registration' }],
};

export const NEW = stage('new', 'Новое', 'neutral', 'backlog', { isInitial: true });
export const ON_RESOLUTION = stage('on_resolution', 'На резолюции', 'info', 'active');
export const DISTRIBUTING = stage('distributing', 'Расписывается', 'info', 'active');
export const IN_WORK = stage('in_work', 'В работе', 'success', 'active');
export const AWAITING_CLOSE = stage('awaiting_close', 'Ждёт закрытия', 'warning', 'active');
export const ACQUAINTING = stage('acquainting', 'Ознакомление', 'info', 'active');
export const CLOSED_ANSWERED = stage(
  'closed_answered',
  'Закрыто: ответ направлен',
  'success',
  'closed',
  { outcome: 'success' },
);
export const CLOSED_NO_ANSWER = stage(
  'closed_no_answer',
  'Отработано без ответа',
  'success',
  'closed',
  { outcome: 'success' },
);
export const ACQUAINTED = stage('acquainted', 'Ознакомлены', 'success', 'closed', {
  outcome: 'success',
});
export const NOT_REGISTERED = stage('not_registered', 'Не зарегистрировано', 'neutral', 'closed', {
  outcome: 'cancelled',
});
export const REGISTERED_BY_MISTAKE = stage(
  'registered_by_mistake',
  'Ошибочно зарегистрировано',
  'danger',
  'closed',
  { outcome: 'cancelled' },
);

export const DRAFT = stage('draft', 'Черновик', 'neutral', 'backlog', { isInitial: true });
export const ON_APPROVAL = stage('on_approval', 'На согласовании', 'info', 'active');
export const ON_SIGNATURE = stage('on_signature', 'На подписи', 'warning', 'active');
export const ON_REGISTRATION = stage('on_registration', 'На регистрации', 'info', 'active');
export const READY_TO_SEND = stage('ready_to_send', 'Готово к отправке', 'info', 'active');
export const SENDING = stage('sending', 'Отправляется', 'info', 'active');
export const SENT = stage('sent', 'Отправлено', 'success', 'closed', { outcome: 'success' });
export const CANCELLED = stage('cancelled', 'Отменено', 'neutral', 'closed', {
  outcome: 'cancelled',
});
export const ANNULLED = stage('annulled', 'Аннулировано', 'danger', 'closed', {
  outcome: 'cancelled',
});
