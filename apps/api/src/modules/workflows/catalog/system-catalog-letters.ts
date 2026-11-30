/* eslint-disable nodus-internal/max-lines-warn -- каталог входящего письма (#463): стадии, кнопки, окна, гейты, действия и правила одного маршрута; разбивка спрятала бы общую картину */
import {
  DEFAULT_GATE_OVERRIDE,
  Permission,
  type ConditionQuantifier,
  type ConditionSubject,
  type StepFieldWrite,
  type TransitionForm,
  type TransitionWindowField,
  type WorkflowActorRole,
  type WorkflowCondition,
  type WorkflowFieldKey,
  type WorkflowValidator,
} from '@nodus/contracts';

import { commentWindow } from './catalog-forms.js';
import { LETTER_CATALOG_REVISION } from './catalog-revisions.js';
import type {
  CatalogAction,
  CatalogCondition,
  CatalogProcessType,
  CatalogRule,
  CatalogStage,
  CatalogStep,
  CatalogWorkflow,
} from './system-catalog.js';

/**
 * Каталог писем (#55, Р5; ревизия 3 — входящие #463, ревизия 4 — сбор
 * отметок «Ознакомлен»): маршрут входящего с
 * резолюцией, поручениями, ознакомлением и итогами; исходящее — заготовка
 * до #464. Коды стадий и кнопок стабильны: на них ссылаются шаги, правила и
 * проверки каталога.
 *
 * Маршрут входящего — чистая настройка ядра (ADR-0027 «Дополнение (16.11)»,
 * `core-recipes.md` «Входящее письмо»): кнопки резолюции жмёт адресат,
 * расписывание — исполнитель письма и расписавший, закрытие — расписавший.
 * Содержимое сверх стадий и кнопок (шаблон «Поручение», действия, правила)
 * живёт в `catalog-content.ts`, засев — `catalog-seed.ts`, ссылки по кодам
 * (`@stage:`, `@transition:`, `@template:`, `@type:`) — `catalog-refs.ts`.
 */

/** Коды серий нумерации писем (создаёт каталог, `NumberSeries`); правило
 *  серии — «общий разрез, каждый год, префикс-ГГГГ/N» (#630, посев и
 *  backfill миграции идентичны). */
export const LETTER_SERIES = {
  incoming: { code: 'letter-incoming', prefix: 'Вх', name: 'Входящие письма' },
  outgoing: { code: 'letter-outgoing', prefix: 'Исх', name: 'Исходящие письма' },
} as const;

const registerPermission = {
  kind: 'permission',
  permission: Permission.CORRESPONDENCE_REGISTER,
} as const;

/** Служебные кнопки правил (#463): человеку они не нужны — их жмёт автоматика,
 *  обходя условия «кто»; условие держит кнопку у настройщика маршрута. */
const catalogAdmin: WorkflowCondition = {
  kind: 'permission',
  permission: Permission.WORKFLOW_MANAGE,
};

const TEMPLATE = '@template:task.assignment/assignment';
const INCOMING_TYPE_REF = '@type:letter-incoming';

/** Условие «кто жмёт» — роль письма из словаря категории (#463). */
const role = (...roles: WorkflowActorRole[]): WorkflowCondition => ({
  kind: 'role_in',
  roles,
});

/** Окно «Поля» (#496): реквизиты резолюции, которые вводит нажавший. */
const fieldsWindow = (...fields: TransitionWindowField[]): TransitionForm => ({
  enabled: true,
  sections: [{ kind: 'fields', fields }],
});

/** Гейт «Заполнены поля»: без этих реквизитов кнопка не пускает. */
const requireFields = (...fields: WorkflowFieldKey[]): WorkflowValidator => ({
  kind: 'fields_required',
  fields,
});

/** Гейт общей выборки (#635): «у записи есть проект», «есть поручение»,
 *  «есть зарегистрированный ответ» — без фильтров, квантор по смыслу. */
const requireRecords = (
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
const RESOLVER_IS_ACTOR = writeFields({ field: 'resolver', value: { kind: 'actor' } });

/** Шаг «Уведомить» людей роли письма. */
const notifyRoles = (roles: WorkflowActorRole[], text: string): CatalogStep => ({
  kind: 'notify',
  recipients: [{ kind: 'role', roles }],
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
const letterAt = (code: string): CatalogCondition => ({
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
const REGISTRATION_WINDOW: TransitionForm = {
  enabled: true,
  sections: [{ kind: 'registration' }],
};

const NEW = stage('new', 'Новое', 'neutral', 'backlog', { isInitial: true });
const ON_RESOLUTION = stage('on_resolution', 'На резолюции', 'info', 'active');
const DISTRIBUTING = stage('distributing', 'Расписывается', 'info', 'active');
const IN_WORK = stage('in_work', 'В работе', 'success', 'active');
const AWAITING_CLOSE = stage('awaiting_close', 'Ждёт закрытия', 'warning', 'active');
const ACQUAINTING = stage('acquainting', 'Ознакомление', 'info', 'active');
const CLOSED_ANSWERED = stage('closed_answered', 'Закрыто: ответ направлен', 'success', 'closed', {
  outcome: 'success',
});
const CLOSED_NO_ANSWER = stage('closed_no_answer', 'Отработано без ответа', 'success', 'closed', {
  outcome: 'success',
});
const ACQUAINTED = stage('acquainted', 'Ознакомлены', 'success', 'closed', { outcome: 'success' });
const NOT_REGISTERED = stage('not_registered', 'Не зарегистрировано', 'neutral', 'closed', {
  outcome: 'cancelled',
});
const REGISTERED_BY_MISTAKE = stage(
  'registered_by_mistake',
  'Ошибочно зарегистрировано',
  'danger',
  'closed',
  { outcome: 'cancelled' },
);

/** «+ Поручение» (#463): одна задача по шаблону «Поручение», форма создания
 *  типа — в окне действия (шаг с `form: true`), защита от повтора снята:
 *  поручений у письма сколько угодно. */
const addAssignment = (id: string): CatalogStep => ({
  kind: 'create_tasks',
  id,
  templateId: TEMPLATE,
  place: { kind: 'same_folder' },
  mode: { kind: 'single' },
  untilClosed: false,
  form: true,
});

const INCOMING_ACTIONS: CatalogAction[] = [
  {
    code: 'add_assignment',
    name: 'Создать поручение',
    stage: 'distributing',
    display: 'button',
    rules: { conditions: [role('executor', 'resolver')] },
    steps: [addAssignment('add_assignment')],
  },
  {
    code: 'add_assignment_in_work',
    name: 'Создать поручение',
    stage: 'in_work',
    display: 'button',
    rules: { conditions: [role('executor', 'resolver')] },
    steps: [addAssignment('add_assignment_in_work')],
  },
  {
    code: 'transfer',
    name: 'Передать другому руководителю',
    stage: 'on_resolution',
    display: 'button',
    rules: { conditions: [role('addressee', 'registrar')] },
    steps: [notifyRoles(['addressee'], 'Вам передано письмо')],
    form: {
      enabled: true,
      sections: [
        { kind: 'fields', fields: ['addressee'] },
        { kind: 'comment', label: 'Комментарий', required: false },
      ],
    },
  },
  {
    code: 'change_executor',
    name: 'Сменить исполнителя письма',
    stage: 'distributing',
    display: 'button',
    rules: { conditions: [role('resolver')] },
    form: fieldsWindow('executor'),
  },
];

const INCOMING_RULES: CatalogRule[] = [
  {
    code: 'assignment_result_to_chat',
    name: 'Итог поручения в чат',
    event: { kind: 'created_closed' },
    steps: [
      {
        kind: 'post_message',
        to: 'record_chat',
        text: { kind: 'text', text: 'Поручение получило итог' },
        attach: 'event_result',
      },
    ],
  },
  {
    code: 'all_assignments_done',
    name: 'Все поручения с итогом',
    event: { kind: 'created_closed' },
    conditions: [
      letterAt('in_work'),
      {
        kind: 'records',
        query: {
          subject: { kind: 'created_from_this' },
          where: [{ kind: 'system_state', state: 'closed' }],
          quantifier: 'all',
        },
      },
    ],
    steps: [
      {
        kind: 'transition',
        target: { subject: { kind: 'self' } },
        to: {
          kind: 'button',
          typeId: INCOMING_TYPE_REF,
          transitionId: '@transition:auto_awaiting',
        },
      },
      notifyRoles(['resolver'], 'Письмо ждёт закрытия'),
    ],
  },
  {
    code: 'assignment_reopened',
    name: 'Поручение вернулось в работу',
    event: { kind: 'created_reopened' },
    conditions: [letterAt('awaiting_close')],
    steps: [
      {
        kind: 'transition',
        target: { subject: { kind: 'self' } },
        to: { kind: 'button', typeId: INCOMING_TYPE_REF, transitionId: '@transition:auto_back' },
      },
    ],
  },
];

const INCOMING_WORKFLOW: CatalogWorkflow = {
  code: 'letter.incoming',
  name: 'Входящее письмо',
  kind: 'letter',
  revision: LETTER_CATALOG_REVISION,
  stages: [
    NEW,
    ON_RESOLUTION,
    DISTRIBUTING,
    IN_WORK,
    AWAITING_CLOSE,
    ACQUAINTING,
    CLOSED_ANSWERED,
    CLOSED_NO_ANSWER,
    ACQUAINTED,
    NOT_REGISTERED,
    REGISTERED_BY_MISTAKE,
  ],
  transitions: [
    {
      code: 'register',
      name: 'Зарегистрировать',
      from: 'new',
      to: 'on_resolution',
      display: 'primary',
      rules: { conditions: [registerPermission] },
      form: REGISTRATION_WINDOW,
      // Номер выдаёт движок в той же транзакции (Р1/O8).
      steps: [
        { kind: 'assign_number' },
        notifyRoles(['addressee'], 'Поступило письмо на резолюцию'),
      ],
    },
    {
      code: 'close_unregistered',
      name: 'Закрыть без регистрации',
      from: 'new',
      to: 'not_registered',
      display: 'button',
      intent: 'service',
      rules: { conditions: [registerPermission] },
      form: commentWindow('Причина', true),
    },
    {
      code: 'cancel_registration',
      name: 'Отменить регистрацию',
      from: 'on_resolution',
      to: 'registered_by_mistake',
      display: 'menu',
      intent: 'service',
      rules: { conditions: [registerPermission] },
      form: commentWindow('Причина', true),
    },
    {
      code: 'to_execution',
      name: 'На исполнение',
      from: 'on_resolution',
      to: 'distributing',
      display: 'primary',
      rules: {
        conditions: [role('addressee')],
        validators: [requireFields('resolution', 'executor')],
      },
      steps: [RESOLVER_IS_ACTOR, notifyRoles(['executor'], 'Распишите поручения')],
      form: fieldsWindow('resolution', 'executor', 'deadline', 'project', 'observers'),
    },
    {
      code: 'distribute_now',
      name: 'Расписать сразу',
      from: 'on_resolution',
      to: 'in_work',
      display: 'button',
      rules: {
        conditions: [role('addressee')],
        validators: [
          requireFields('resolution'),
          requireRecords('У письма указан проект', { kind: 'project' }),
        ],
      },
      // Расписавший — нажавший; исполнитель письма он НЕ становится (вердикт
      // владельца 07.12: руководитель исполнителем письма не бывает) —
      // ответственного за письмо можно указать в окне, не обязательно.
      steps: [
        RESOLVER_IS_ACTOR,
        {
          kind: 'create_tasks',
          id: 'distribute_now',
          templateId: TEMPLATE,
          place: { kind: 'same_folder' },
          // «Расписать сразу» (#463): строки поручений в окне — название,
          // исполнитель и срок на строку, по задаче на строку.
          mode: { kind: 'rows' },
          untilClosed: false,
        },
      ],
      form: fieldsWindow('resolution', 'executor', 'deadline', 'project', 'observers'),
    },
    {
      code: 'for_acquaintance',
      name: 'Для ознакомления',
      from: 'on_resolution',
      to: 'acquainting',
      display: 'button',
      rules: { conditions: [role('addressee')], validators: [requireFields('readers')] },
      steps: [RESOLVER_IS_ACTOR, notifyRoles(['reader'], 'Ознакомьтесь с письмом')],
      form: fieldsWindow('readers'),
    },
    {
      code: 'assignments_done',
      name: 'Поручения расписаны',
      from: 'distributing',
      to: 'in_work',
      display: 'primary',
      rules: {
        conditions: [role('executor')],
        validators: [
          requireRecords('У письма указан проект', { kind: 'project' }),
          requireRecords('Есть хотя бы одно поручение', { kind: 'created_from_this' }),
        ],
      },
    },
    {
      code: 'no_assignments',
      name: 'Поручения не требуются',
      from: 'distributing',
      to: 'awaiting_close',
      display: 'button',
      rules: { conditions: [role('executor')] },
      steps: [notifyRoles(['resolver'], 'Поручения не требуются')],
      form: commentWindow('Причина', true),
    },
    {
      code: 'return_to_resolver',
      name: 'Вернуть руководителю',
      from: 'distributing',
      to: 'on_resolution',
      display: 'button',
      rules: { conditions: [role('executor')] },
      steps: [notifyRoles(['addressee'], 'Письмо вернули на резолюцию')],
      form: commentWindow('Причина', true),
    },
    {
      code: 'close_answered',
      name: 'Закрыто: ответ направлен',
      from: 'awaiting_close',
      to: 'closed_answered',
      display: 'primary',
      rules: {
        conditions: [role('resolver')],
        validators: [requireRecords('Есть зарегистрированный ответ', { kind: 'replies' })],
      },
    },
    {
      code: 'close_no_answer',
      name: 'Отработано без ответа',
      from: 'awaiting_close',
      to: 'closed_no_answer',
      display: 'button',
      rules: { conditions: [role('resolver')] },
      form: commentWindow('Причина', true),
    },
    {
      code: 'reopen',
      name: 'Вернуть в работу',
      from: 'awaiting_close',
      to: 'distributing',
      display: 'button',
      rules: { conditions: [role('resolver')] },
      steps: [notifyRoles(['executor'], 'Распишите поручения')],
      form: commentWindow('Причина', true),
    },
    {
      // Служебное закрытие расписавшего на «В работе» (#463): письмо можно
      // закрыть, не дожидаясь всех итогов поручений.
      code: 'close_answered_in_work',
      name: 'Закрыто: ответ направлен',
      from: 'in_work',
      to: 'closed_answered',
      display: 'button',
      intent: 'service',
      rules: {
        conditions: [role('resolver')],
        validators: [requireRecords('Есть зарегистрированный ответ', { kind: 'replies' })],
      },
    },
    {
      code: 'close_no_answer_in_work',
      name: 'Отработано без ответа',
      from: 'in_work',
      to: 'closed_no_answer',
      display: 'button',
      intent: 'service',
      rules: { conditions: [role('resolver')] },
      form: commentWindow('Причина', true),
    },
    {
      // Кнопка правила «Все поручения с итогом»: жмёт автоматика.
      code: 'auto_awaiting',
      name: 'Ждёт закрытия',
      from: 'in_work',
      to: 'awaiting_close',
      display: 'menu',
      intent: 'service',
      rules: { conditions: [catalogAdmin] },
    },
    {
      // Кнопка правила «Поручение вернулось в работу»: жмёт автоматика.
      code: 'auto_back',
      name: 'Вернуть в работу',
      from: 'awaiting_close',
      to: 'in_work',
      display: 'menu',
      intent: 'service',
      rules: { conditions: [catalogAdmin] },
    },
    {
      code: 'acquainted',
      name: 'Ознакомлен',
      from: 'acquainting',
      to: 'acquainted',
      display: 'primary',
      rules: { conditions: [role('reader')] },
      // Сбор отметок (#434): жмёт каждый получатель ознакомления, кворум
      // «все», одновременно. Автор письма не исключается: отметку ставит
      // тот, кого ознакомили, а не тот, кто отправил.
      press: {
        sources: [{ kind: 'role', roles: ['reader'] }],
        quorum: { kind: 'all' },
        order: 'parallel',
        excludeAuthor: false,
      },
    },
  ],
  actions: INCOMING_ACTIONS,
  rules: INCOMING_RULES,
};

const DRAFT = stage('draft', 'Черновик', 'neutral', 'backlog', { isInitial: true });
const CANCELLED = stage('cancelled', 'Отменено', 'danger', 'closed', { outcome: 'cancelled' });

const OUTGOING_WORKFLOW: CatalogWorkflow = {
  code: 'letter.outgoing',
  name: 'Исходящее письмо',
  kind: 'letter',
  revision: LETTER_CATALOG_REVISION,
  stages: [DRAFT, CANCELLED],
  transitions: [
    {
      code: 'cancel',
      name: 'Отменить',
      from: null,
      to: 'cancelled',
      display: 'menu',
      intent: 'service',
      rules: { conditions: [{ kind: 'role_in', roles: ['author'] }] },
      form: commentWindow('Причина отмены', true),
    },
  ],
};

const INCOMING_TYPE: CatalogProcessType = {
  code: 'letter-incoming',
  name: 'Входящее письмо',
  category: 'letter',
  direction: 'incoming',
  icon: 'file-text',
  color: 'info',
  description: 'Входящая корреспонденция: регистрация и резолюция',
  sortOrder: 10,
  numbering: LETTER_SERIES.incoming,
};

const OUTGOING_TYPE: CatalogProcessType = {
  code: 'letter-outgoing',
  name: 'Исходящее письмо',
  category: 'letter',
  direction: 'outgoing',
  icon: 'send',
  color: 'success',
  description: 'Исходящая корреспонденция: подготовка и отправка',
  sortOrder: 11,
  numbering: LETTER_SERIES.outgoing,
};

/** Типы и маршруты писем для системного каталога. */
export const LETTER_CATALOG_PROCESS_TYPES: readonly {
  type: CatalogProcessType;
  workflow: CatalogWorkflow;
}[] = [
  { type: INCOMING_TYPE, workflow: INCOMING_WORKFLOW },
  { type: OUTGOING_TYPE, workflow: OUTGOING_WORKFLOW },
];
