import { z } from 'zod';

import { filterTreeQueryParam } from '../lists/filter-query.schemas.js';

import { counterpartyRefSchema } from '../counterparties/counterparty.schemas.js';
import { customFieldRefSchema } from '../custom-fields/custom-field-refs.js';
import {
  customFieldValuesInputSchema,
  customFieldValuesPatchSchema,
  customFieldValuesSchema,
} from '../custom-fields/custom-field-values.js';
import { customFieldFormulasSchema } from '../custom-fields/formula-api.schemas.js';
import { userRefSchema } from '../directory/user-ref.schema.js';
import { pinnedCardTabsSchema } from '../views/card-tabs.schemas.js';
import { cursorQuerySchema } from '../pagination/paginated.schema.js';
import { unreadBucketsSchema } from '../chat/unread-buckets.schemas.js';
import {
  projectColorSchema,
  projectMembershipKindSchema,
  projectObserverKindSchema,
  projectParticipantSourceSchema,
  projectRoleSchema,
  projectStatusSchema,
  projectVisibilitySchema,
} from './project-primitives.schemas.js';
import {
  projectArchivedFilterSchema,
  projectSortDirSchema,
  projectSortFieldSchema,
  projectStageSchema,
} from './project-stage.schemas.js';
import { projectCompositionInputSchema } from './folder-tree.schemas.js';

export * from './project-primitives.schemas.js';
export * from './project-type-form.schemas.js';
export * from './project-catalog.schemas.js';

/**
 * Основные контракты модуля проектов (#52, ADR-0030, #856): карточка, список,
 * состав, запросы создания/правки и смена видимости.
 */

/** Тип проекта — справочник «Автоматизации» (сид: «Договор», «Тема»).
 *  Форма типа — слоты атрибутов (Р10): диалоги проекта показывают только
 *  привязанные типу атрибуты в состояниях слотов. */
export const projectTypeRefSchema = z.object({
  id: z.uuid(),
  name: z.string().min(1),
});
export type ProjectTypeRef = z.infer<typeof projectTypeRefSchema>;

/** Портфель — плоский список группировки проектов (один заказчик — один
 *  большой объект; состав заказчиков выводится из проектов). */
export const projectGroupRefSchema = z.object({
  id: z.uuid(),
  name: z.string().min(1),
});
export type ProjectGroupRef = z.infer<typeof projectGroupRefSchema>;

/** Моё участие в проекте: перечисление источников (false везде — не участвую;
 *  «участник» = динамика задач или ручной member). */
export const projectMyMembershipSchema = z.object({
  manager: z.boolean(),
  assistant: z.boolean(),
  participant: z.boolean(),
  observer: z.boolean(),
});
export type ProjectMyMembership = z.infer<typeof projectMyMembershipSchema>;

export const projectListItemSchema = z.object({
  id: z.uuid(),
  /** Шифр договора; null — «тема» без шифра. */
  code: z.string().min(1).nullable(),
  name: z.string().min(1),
  color: projectColorSchema,
  /** Руководитель проекта (дефолт — создатель). */
  manager: userRefSchema.nullable(),
  /** Помощники руководителя (несколько, ≤ 10). */
  assistants: z.array(userRefSchema),
  myMembership: projectMyMembershipSchema,
  visibility: projectVisibilitySchema,
  /** Производное состояние (`active`/`completed`/`archived`) из стадии и архива (#856). */
  status: projectStatusSchema,
  /** Маршрут типа проекта, по которому движется проект (#856). */
  workflowId: z.uuid(),
  /** Текущий статус проекта по маршруту его типа (#856). */
  stage: projectStageSchema,
  /** Признак системного архива (ортогонален статусу маршрута, #856). */
  archivedAt: z.iso.datetime().nullable(),
  type: projectTypeRefSchema.nullable(),
  portfolio: projectGroupRefSchema.nullable(),
  /** Заказчик — контрагент справочника (#460, ADR-0033). */
  client: counterpartyRefSchema.nullable(),
  /** Участники — живой состав БЕЗ наблюдателей (руководство, задачи,
   *  ручное добавление); наблюдатели — отдельным полем карточки. */
  membersCount: z.number().int().min(0),
  membersPreview: z.array(userRefSchema),
  endDate: z.iso.date().nullable(),
  /** Последняя активность (для сортировки журнала). */
  activityAt: z.iso.datetime(),
  /** Атрибуты строки списка (#632, Р9): значения, ссылки и формулы — колонки
   *  журнала проектов показывают их без отдельных запросов. */
  customFields: customFieldValuesSchema.optional(),
  customFieldRefs: z.array(customFieldRefSchema).optional(),
  customFieldFormulas: customFieldFormulasSchema.optional(),
  /** Признак ожидания ручной вехи маршрута от текущего пользователя (#1416). */
  requiresMyAction: z.boolean().optional(),
  /** Созревшая ручная веха ждёт нажатия текущего пользователя дольше 24ч (красный чип, #1416). */
  actionOverdue: z.boolean().optional(),
  /** Проект лично закреплён текущим пользователем вверху журнала. */
  isPinned: z.boolean().optional(),
  /** Метка времени закрепления проекта текущим пользователем (UTC ISO 8601). */
  pinnedAt: z.iso.datetime().nullable().optional(),
});

export type ProjectListItem = z.infer<typeof projectListItemSchema>;

/** Что текущий сотрудник может с проектом (сервер — истина, I8). */
export const projectAccessSchema = z.object({
  /** Правка полей, статусы, состав (руководитель, помощники, project.manage). */
  canManage: z.boolean(),
  /** Управление составом (закрытый: добавить/снять участника и наблюдателя). */
  canManageMembers: z.boolean(),
  /** «Присоединиться» (открытый, не-участник). */
  canJoin: z.boolean(),
  /** «Покинуть» (вступивший наблюдатель). */
  canLeave: z.boolean(),
  /** Публикация в канал проекта. */
  canPostToChannel: z.boolean(),
  /** Перевод открытого проекта в закрытый (руководитель или `project.manage`, #1794). */
  canMakeSecret: z.boolean(),
  /** Передача руководства (действующий руководитель или `project.manage`, #1794). */
  canTransfer: z.boolean(),
  /** Перенос в системный архив: только у завершённого неархивного проекта (#856). */
  canArchive: z.boolean(),
  /** Возврат из системного архива: руководитель или `project.manage` (#856). */
  canUnarchive: z.boolean(),
});
export type ProjectAccess = z.infer<typeof projectAccessSchema>;

export const projectDetailSchema = projectListItemSchema.extend({
  description: z.string(),
  creator: userRefSchema,
  /** Наблюдатели проекта (источник `observer`: приглашённые руководством,
   *  вступившие сами, создатель-не-руководитель) — просмотр без прав правки.
   *  Вердикт владельца 29.10 (В2): наблюдатель — ручной механизм состава,
   *  участники же приходят из задач. */
  observers: z.array(userRefSchema),
  startDate: z.iso.date().nullable(),
  completedAt: z.iso.datetime().nullable(),
  /** Значения атрибутов проекта по id определения (одно определение на
   *  портал; место — тип проекта, #631). */
  customFields: customFieldValuesSchema,
  customFieldRefs: z.array(customFieldRefSchema),
  /** Формульные ячейки (#632): своя/типовая формула и ошибка (производное). */
  customFieldFormulas: customFieldFormulasSchema.optional(),
  access: projectAccessSchema,
  /** Сводка структуры (#467): дефолт вкладки карточки — «Структура» первична,
   *  когда есть узел с прямыми задачами-детьми (вердикт владельца 07.11). */
  structureSummary: z.object({
    nodeCount: z.number().int().min(0),
    hasTaskNodes: z.boolean(),
  }),
  /** Закреплённые типом проекта вкладки карточки (отфильтрованы сервером по правам, #637). */
  defaultTabs: pinnedCardTabsSchema.optional(),
  createdAt: z.iso.datetime(),
});

export type ProjectDetail = z.infer<typeof projectDetailSchema>;

/** Лимиты проекта (допущения техплана #52). */
export const PROJECT_LIMITS = {
  assistants: 10,
  observers: 100,
  nameLength: 200,
  codeLength: 64,
  descriptionLength: 2000,
} as const;

/**
 * Сентинел фильтра `portfolioId` журнала: папка «Без портфеля» (#559). Один
 * литерал на фронт и API — иначе папка и фильтр разъедутся.
 */
export const NO_PORTFOLIO_FILTER = 'none';

export const listProjectsQuerySchema = cursorQuerySchema.extend({
  scope: z.enum(['mine', 'all']).default('mine'),
  search: z.string().trim().min(1).max(128).optional(),
  /** «Моя роль»: руководитель / помощник / участник / наблюдатель. */
  role: projectRoleSchema.optional(),
  visibility: projectVisibilitySchema.optional(),
  status: projectStatusSchema.optional(),
  /** Фильтр по типу проекта (#856). */
  typeId: z.uuid().optional(),
  /** Фильтр по конкретной стадии маршрута (#856). */
  stageId: z.uuid().optional(),
  /** Фильтр по набору стадий маршрута (через запятую или массивом, #856). */
  stageIds: z
    .preprocess(
      (value) => (typeof value === 'string' ? value.split(',').filter(Boolean) : value),
      z.array(z.uuid()).max(50),
    )
    .optional(),
  /** Режим показа архивных проектов (#856): по умолчанию архивные скрыты. */
  archived: projectArchivedFilterSchema.default('exclude'),
  /** Поле серверной сортировки списка проектов (#856). */
  sortBy: projectSortFieldSchema.optional(),
  /** Направление серверной сортировки списка проектов (#856). */
  sortDir: projectSortDirSchema.optional(),
  /** Портфель-папка журнала (#559): uuid портфеля либо `none` — проекты без
   *  портфеля (сентинел в URL, отдельного параметра нет). */
  portfolioId: z.uuid().or(z.literal(NO_PORTFOLIO_FILTER)).optional(),
  /** Проекты сотрудника (вкладка «Проекты» карточки сотрудника). */
  memberId: z.uuid().optional(),
  /** Проекты заказчика (вкладка «Проекты» карточки контрагента, #460). */
  clientId: z.uuid().optional(),
  /** Только проекты, ожидающие ручной кнопки маршрута от текущего пользователя (#1416). */
  actionRequired: z
    .preprocess(
      (value) => (value === 'true' ? true : value === 'false' ? false : value),
      z.boolean(),
    )
    .optional(),
  /** Универсальное дерево условий фильтрации и/или сохранённый фильтр (#1319). */
  filterTree: filterTreeQueryParam.optional(),
  viewId: z.uuid().optional(),
});

export type ListProjectsQuery = z.infer<typeof listProjectsQuerySchema>;

/** `GET /projects/counters` (#1416): счётчики раздела «Проекты» для левой рейки. */
export const projectCountersSchema = z.object({
  /** Количество проектов, ждущих ручной кнопки руководства от текущего пользователя. */
  actionRequired: z.number().int().min(0),
  /** Единый четырёхуровневый счётчик (красный — ждёт > 24ч, серый — ждёт в срок, точка — автосмена стадии). */
  buckets: unreadBucketsSchema,
});
export type ProjectCounters = z.infer<typeof projectCountersSchema>;

/** Создание проекта: простое окно (мастер — #468). Видимость по умолчанию —
 *  настройка портала (Р7); руководитель по умолчанию — создатель. */
export const createProjectBodySchema = z.object({
  name: z.string().trim().min(1).max(PROJECT_LIMITS.nameLength),
  code: z.string().trim().min(1).max(PROJECT_LIMITS.codeLength).optional(),
  description: z.string().trim().max(PROJECT_LIMITS.descriptionLength).optional(),
  color: projectColorSchema.optional(),
  /** Тип обязателен (допущение: сид «Договор» + «Тема»). */
  typeId: z.uuid(),
  portfolioId: z.uuid().nullable().optional(),
  clientId: z.uuid().nullable().optional(),
  managerId: z.uuid().optional(),
  assistantIds: z.array(z.uuid()).max(PROJECT_LIMITS.assistants).optional(),
  /** Наблюдатели, заданные при создании (просмотр без прав правки): ручные
   *  ряды source=observer/kind=invited. Участники приходят из задач. */
  observers: z.array(z.uuid()).max(PROJECT_LIMITS.observers).optional(),
  visibility: projectVisibilitySchema.optional(),
  startDate: z.iso.date().nullable().optional(),
  endDate: z.iso.date().nullable().optional(),
  /** Значения counter-полей отбрасываются молча (номер выдаёт процесс, #630). */
  customFields: customFieldValuesInputSchema.optional(),
  /** Номер «при создании» с пустым полем в виде номера — подтверждено (#630). */
  confirmEmptyNumberParts: z.literal(true).optional(),
  /** Состав проекта из стартовой формы создания (#468 п.6, #38 п.16). */
  composition: projectCompositionInputSchema.optional(),
});

export type CreateProjectBody = z.infer<typeof createProjectBodySchema>;

/** Правка полей (руководитель, помощники, project.manage): null очищает.
 *  Передача руководства, смена видимости на секретный и статусы — отдельные
 *  действия (допущения #52); перенос между портфелями — здесь. */
export const updateProjectBodySchema = z
  .object({
    name: z.string().trim().min(1).max(PROJECT_LIMITS.nameLength).optional(),
    code: z.string().trim().min(1).max(PROJECT_LIMITS.codeLength).nullable().optional(),
    description: z.string().trim().max(PROJECT_LIMITS.descriptionLength).nullable().optional(),
    color: projectColorSchema.optional(),
    portfolioId: z.uuid().nullable().optional(),
    clientId: z.uuid().nullable().optional(),
    assistantIds: z.array(z.uuid()).max(PROJECT_LIMITS.assistants).optional(),
    visibility: projectVisibilitySchema.optional(),
    startDate: z.iso.date().nullable().optional(),
    endDate: z.iso.date().nullable().optional(),
    customFields: customFieldValuesPatchSchema.optional(),
  })
  .refine((v) => Object.keys(v).length > 0, { message: 'empty update' });

export type UpdateProjectBody = z.infer<typeof updateProjectBodySchema>;

/** Статусные действия: завершение — метка; архив — заморозка (создание задач
 *  в проекте — 422); возврат в работу — руководитель или project.manage. */
export const projectStatusBodySchema = z.object({
  status: projectStatusSchema,
});

export type ProjectStatusBody = z.infer<typeof projectStatusBodySchema>;

/** Передача руководства: прежний руководитель без иных источников участия
 *  становится наблюдателем-создателем (Т5). */
export const projectTransferBodySchema = z.object({
  managerId: z.uuid(),
});

export type ProjectTransferBody = z.infer<typeof projectTransferBodySchema>;

/** Строка вкладки «Участники»: сотрудник + источник участия. */
export const projectMemberSchema = z.object({
  user: userRefSchema,
  source: projectParticipantSourceSchema,
  observerKind: projectObserverKindSchema.nullable(),
  joinedAt: z.iso.datetime(),
  /** Число незакрытых задач проекта, в которых участвует сотрудник (для предупреждения при снятии из закрытого проекта, #1794). */
  activeTaskCount: z.number().int().min(0).optional(),
});

export type ProjectMember = z.infer<typeof projectMemberSchema>;

/** Короткая ссылка на активную задачу, в которой участвует внешний сотрудник закрытого проекта (#1794). */
export const projectExternalTaskRefSchema = z.object({
  id: z.uuid(),
  number: z.number().int(),
  title: z.string(),
});
export type ProjectExternalTaskRef = z.infer<typeof projectExternalTaskRefSchema>;

/** Сотрудник вне состава закрытого проекта, привлечённый к одной или нескольким активным задачам (#1794). */
export const projectExternalTaskMemberSchema = z.object({
  user: userRefSchema,
  tasks: z.array(projectExternalTaskRefSchema),
});
export type ProjectExternalTaskMember = z.infer<typeof projectExternalTaskMemberSchema>;

/** Список внешних сотрудников с точечным доступом по активным задачам закрытого проекта (#1794). */
export const projectExternalTaskMembersSchema = z.object({
  items: z.array(projectExternalTaskMemberSchema),
});
export type ProjectExternalTaskMembers = z.infer<typeof projectExternalTaskMembersSchema>;

/** Ручное добавление руководством: в секретный — участник или наблюдатель,
 *  в открытый — только наблюдатель (участники открытого живут из задач). */
export const projectMemberAddBodySchema = z.object({
  userId: z.uuid(),
  kind: projectMembershipKindSchema,
});

export type ProjectMemberAddBody = z.infer<typeof projectMemberAddBodySchema>;

/** Превью перевода проекта в секретный (#541): правило «переход не отбирает
 *  уже выданную работу». `willBecomeMembers` — носители ролей задач и
 *  решающие с ожидающим действием (станут участниками в той же транзакции);
 *  `willLoseAccess` — наблюдатели задач вне состава и самовступившие. */
export const projectSecretPreviewSchema = z.object({
  willBecomeMembers: z.array(
    z.object({
      user: userRefSchema,
      roles: z.array(z.enum(['creator', 'assignee', 'coexecutor', 'decider'])),
      taskCount: z.number().int().min(0),
    }),
  ),
  willLoseAccess: z.array(
    z.object({
      user: userRefSchema,
      kind: z.enum(['observer', 'joined']),
      taskCount: z.number().int().min(0),
    }),
  ),
});

export type ProjectSecretPreview = z.infer<typeof projectSecretPreviewSchema>;
