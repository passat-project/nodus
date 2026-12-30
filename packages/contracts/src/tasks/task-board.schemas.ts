import { z } from 'zod';

import { filterTreeQueryParam } from '../lists/filter-query.schemas.js';

import {
  stageColorSchema,
  stageOutcomeSchema,
  taskSystemStateSchema,
  type StageColor,
  type TaskSystemState,
} from '../workflows/workflow-primitives.schemas.js';
import { pressEntryStateSchema } from '../workflows/press.js';
import { unreadBucketsSchema } from '../chat/unread-buckets.schemas.js';
import { nodeKindIconSchema } from '../projects/node-kind.schemas.js';

export { unreadBucketsSchema };

/**
 * Схемы доски, стадий, счётчиков и режимов раздела «Задачи» (#378, #438).
 */

/** Максимальная длина названия задачи и подзадачи (общая граница для API и UI, #1969). */
export const TASK_TITLE_MAX_LENGTH = 200;

/** Стадия маршрута процесса = колонка канбана (#378, #438; ADR-0024). */
export const taskStageSchema = z.object({
  id: z.uuid(),
  name: z.string().min(1),
  order: z.number().int().min(0),
  systemState: taskSystemStateSchema,
  color: stageColorSchema,
  /** Итог этапа «Итог» (closed): выполнена/отменена — чип закрытой задачи
   *  (#378); у открытых стадий отсутствует. */
  outcome: stageOutcomeSchema.nullable().optional(),
  /** Тип-владелец стадии: межтиповой каталог GET /tasks/stages без typeId
   *  (#378); у запроса одного типа отсутствует. */
  typeId: z.uuid().optional(),
  typeName: z.string().min(1).optional(),
  /** Идентификаторы стадий того же маршрута, из которых существует прямой переход
   *  в эту стадию без обязательного окна (для массовой смены статуса, #1970). */
  bulkDirectFromStageIds: z.array(z.uuid()).optional(),
  /** Идентификаторы стадий, из которых в эту стадию ведут только переходы
   *  с обязательной формой (для поясняющей подсказки в массовом меню «Статус», #1970). */
  bulkFormOnlyFromStageIds: z.array(z.uuid()).optional(),
});

export type TaskStage = z.infer<typeof taskStageSchema>;

/** Стадия + счётчики колонки канбана (шапки и сводка страницы; totals в
 *  list-ответах запрещены каноном api-conventions — счётчики живут в каталоге). */
export const taskStageWithCountSchema = taskStageSchema.extend({
  count: z.number().int().min(0),
  overdueCount: z.number().int().min(0),
});

export type TaskStageWithCount = z.infer<typeof taskStageWithCountSchema>;

/** Раздельные четырёхуровневые счётчики по ролям переключателя «Задачи» (#1416). */
export const taskRoleBucketsSchema = z.object({
  assignee: unreadBucketsSchema,
  creator: unreadBucketsSchema,
  coexecutor: unreadBucketsSchema,
  observer: unreadBucketsSchema,
});
export type TaskRoleBuckets = z.infer<typeof taskRoleBucketsSchema>;

/** Счётчики раздела «Задачи» для бейджа в левой рейке и ролей (#438, #1416, #2028). */
export const taskCountersSchema = z.object({
  /** Количество видимых пользователю задач, требующих его действия сейчас. */
  actionRequired: z.number().int().min(0),
  /** Количество видимых незакрытых задач с непрочитанными сообщениями в чате (#2028). */
  unreadMessages: z.number().int().min(0),
  /** Количество просроченных задач в личном срезе пользователя. */
  overdue: z.number().int().min(0),
  /** Единый четырёхуровневый счётчик раздела для левой рейки и мобильной навигации. */
  buckets: unreadBucketsSchema,
  /** Раздельные счётчики по ролям («Делаю» / «Поручил» / «Помогаю» / «Наблюдаю»). */
  byRole: taskRoleBucketsSchema,
});
export type TaskCounters = z.infer<typeof taskCountersSchema>;

/** Режим экрана «Задачи» (#438, #2028): единый переключатель для канбана и списка. */
export const taskListModeSchema = z.enum([
  'my_actions',
  'my_unread',
  'all_mine',
  'all',
  'my_overdue',
]);
export type TaskListMode = z.infer<typeof taskListModeSchema>;

/** Состояние активного раунда коллективного нажатия на карточке канбана (#1360). */
export const taskPrimaryPressSchema = z.object({
  /** Сколько участников уже сдали свою отметку. */
  pressed: z.number().int().min(0),
  /** Всего активных участников раунда (без снятых). */
  total: z.number().int().min(1),
  /** Может ли текущий пользователь нажать кнопку прямо сейчас. */
  canSubmit: z.boolean(),
  /** Статус отметки текущего пользователя (`pressed` — уже нажал и ждёт остальных). */
  myState: pressEntryStateSchema.nullable(),
});
export type TaskPrimaryPress = z.infer<typeof taskPrimaryPressSchema>;

/** Главная кнопка-действие на карточке канбана (#438): батч-расчёт сервером без N+1. */
export const taskPrimaryActionSchema = z.object({
  kind: z.enum(['transition', 'action', 'press']),
  id: z.uuid(),
  name: z.string().min(1),
  /** Требует открытия окна перед выполнением (форма кнопки, шаги, заполняемые в окне гейты или отметка сбора). */
  needsForm: z.boolean(),
  /** Кнопка видна, но упёрлась во внешние блокеры (нельзя закрыть вводом в окне) — карточка показывает замочек и тултип с причинами (#1441). */
  blocked: z.boolean(),
  blockedReason: z.string().nullable().optional(),
  /** Есть ещё доступные переходы или действия, кроме главной кнопки —
   *  карточка канбана показывает стрелочку split-кнопки с выпадающим меню. */
  hasMore: z.boolean().optional(),
  /** Системное состояние и итог целевой стадии перехода — для единой
   *  смысловой иконки главной кнопки (как в карточке и выпадающем меню). */
  toStageState: taskSystemStateSchema.optional(),
  toStageOutcome: stageOutcomeSchema.nullable().optional(),
  /** Прогресс и состояние текущего пользователя для `kind === 'press'` (#1360). */
  press: taskPrimaryPressSchema.optional(),
});
export type TaskPrimaryAction = z.infer<typeof taskPrimaryActionSchema>;

/** Query-параметры каталога стадий `GET /tasks/stages` (#438). */
export const taskStagesQuerySchema = z.object({
  scope: z.enum(['mine', 'all']).default('mine'),
  /** Режим экрана: при передаче имеет приоритет над `scope`. */
  mode: taskListModeSchema.optional(),
  role: z.enum(['assignee', 'creator', 'coexecutor', 'observer', 'decider']).optional(),
  typeId: z.uuid().optional(),
  projectId: z.uuid().optional(),
  /** Срез колонки этапа «Итог» (дней с момента завершения, #438). */
  recentClosedDays: z.coerce.number().int().min(1).max(365).optional(),
  /** Универсальное дерево условий фильтрации и/или сохранённый вид (#1319). */
  filterTree: filterTreeQueryParam.optional(),
  viewId: z.uuid().optional(),
});
export type TaskStagesQuery = z.infer<typeof taskStagesQuerySchema>;

/** Ветка задачи для панели-навигатора: дерево от корневого предка,
 *  вложенность любой глубины; текущая задача резолвится на клиенте по id.
 *  Узел, который зрителю не виден (`hidden`), раскрывает только номер:
 *  ни названия, ни стадии (#343, канон владельца 19.10: не участник —
 *  задачу не видит). */
export interface TaskBranchNode {
  id: string;
  number: number;
  title: string;
  hidden: boolean;
  stageName: string | null;
  stageColor: StageColor | null;
  systemState: TaskSystemState | null;
  children: TaskBranchNode[];
}

/** Zod-схема узла ветки задачи (рекурсивная). */
export const taskBranchNodeSchema: z.ZodType<TaskBranchNode> = z.lazy(() =>
  z.object({
    id: z.uuid(),
    number: z.number().int().min(1),
    title: z.string().min(1),
    hidden: z.boolean(),
    stageName: z.string().min(1).nullable(),
    stageColor: stageColorSchema.nullable(),
    systemState: taskSystemStateSchema.nullable(),
    children: z.array(taskBranchNodeSchema),
  }),
);

/** Корневая обёртка дерева ветки задачи. */
export const taskBranchSchema = z.object({ root: taskBranchNodeSchema });
export type TaskBranch = z.infer<typeof taskBranchSchema>;

/** Краткая ссылка на папку структуры проекта в карточке задачи (#557, #2068). */
export const taskNodeRefSchema = z.object({
  id: z.uuid(),
  name: z.string().min(1),
  /** Монохромная иконка вида папки (`NodeKind.icon`) для хлебных крошек (#2068). */
  icon: nodeKindIconSchema.nullable().optional(),
});
export type TaskNodeRef = z.infer<typeof taskNodeRefSchema>;
