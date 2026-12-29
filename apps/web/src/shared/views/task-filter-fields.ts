import { useMemo } from 'react';
import type { TaskListItem } from '@nodus/contracts';
import { filtersStrings, isOpenState, listSystemFieldLabel, ui } from '@nodus/contracts';

import { useAliveProcessTypes } from '../api/process-types-api.js';
import { useProjectsList } from '../api/projects-list.js';
import { useTaskStages } from '../api/task-stages.js';
import { useActiveUsersList } from '../api/users-list.js';
import { useAuthStore } from '../auth-store.js';
import { useCustomFieldFilterDefs } from '../custom-fields/filter-defs.js';
import { customFieldValuesOf } from '../custom-fields/queries.js';
import { localIsoDay } from '../lib/local-day.js';
import { CLOSED_SLICE_FIELD_ID } from './filter-tree-codec.js';
import { isFilterConditionValue, type FilterFieldDef, type FilterValue } from './list-filters.js';
import { usePortfolioFilterDef } from './portfolio-filter-fields.js';
import type { FilterPreset } from './use-list-toolbar.js';

/** 5 базовых видимых полей быстрого поповера Задач по умолчанию (#1319 §4a). */
export const TASK_DEFAULT_VISIBLE_FIELDS: readonly string[] = [
  'stage',
  'assignee',
  'creator',
  'deadline',
  CLOSED_SLICE_FIELD_ID,
];

/** Служебные/клиентские ключи фильтра Задач, передаваемые отдельными query-параметрами (не в `filterTree`). */
export const TASK_EXCLUDE_FROM_SERVER_TREE: ReadonlySet<string> = new Set([
  'scope',
  'role',
  'overdue',
  'portfolio',
]);

/** Поисковая строка задачи: номер + название (подстрока, без регистра). */
export const taskSearchText = (t: TaskListItem) => `${t.number} ${t.title}`;

/** Проект строки — для фильтра «Портфель» (#559): связь стабильна, чтобы
 *  реестр фильтров не пересобирался на каждый рендер. */
const taskProjectIdOf = (t: TaskListItem) => t.project?.id ?? null;

/** Просрочена: срок в прошлом, а работа не сдана (фаза open). Сданная на
 *  утверждение и закрытая — не просрочены (ADR-0020, дополнение 2). */
export function isTaskOverdue(t: TaskListItem, now: number): boolean {
  if (!t.deadline || !isOpenState(t.stage.systemState)) return false;
  return new Date(t.deadline).getTime() < now;
}

/** Встроенные пресеты задач (левая колонка панели, модель Битрикс24):
 *  быстрое применение кликом; «скрепка» — любой пресет по умолчанию. */
export const taskBuiltinPresets: FilterPreset[] = [
  { id: 'attention', name: ui.tasks.presetAttention, state: { scope: 'my_unread' } },
  { id: 'my-actions', name: ui.tasks.presetMyActions, state: { scope: 'my_actions' } },
  { id: 'all-available', name: ui.tasks.scopeAll, state: { scope: 'all' } },
  {
    id: 'mine-decisions',
    name: ui.tasks.presetDecisions,
    state: { role: 'decider' },
  },
  { id: 'active', name: ui.tasks.stageStates.active, state: { systemState: 'active' } },
  { id: 'mine-assignee', name: ui.tasks.roles.assignee, state: { role: 'assignee' } },
  { id: 'mine-creator', name: ui.tasks.roles.creator, state: { role: 'creator' } },
  { id: 'overdue', name: ui.tasks.presetOverdue, state: { overdue: 'yes' } },
  // «Ждут моего утверждения» (#378): я постановщик × этап «Утверждение».
  {
    id: 'awaiting',
    name: ui.tasks.presetAwaiting,
    state: { role: 'creator', systemState: 'done' },
  },
  // «Завершённые» — состояние closed (каталог API: «Завершена»/«Отменена»);
  // done — «На утверждении», работа ещё не принята.
  { id: 'done', name: ui.tasks.stageStates.closed, state: { systemState: 'closed' } },
];

/** Пресеты СПИСКА задач: совпадают с общим набором (включая «Ждут моего решения»). */
export const taskListPresets: FilterPreset[] = taskBuiltinPresets;

/** Крайний срок в диапазоне дат: день — локальный, как в чипе срока
 *  (`formatDateTime`); UTC-срез терял сроки сразу после местной полуночи. */
export function deadlineMatch(item: TaskListItem, value: FilterValue): boolean {
  if (typeof value !== 'object' || value === undefined || isFilterConditionValue(value))
    return true;
  if (!item.deadline) return false;
  const day = localIsoDay(item.deadline) ?? item.deadline.slice(0, 10);
  if (value.from && day < value.from) return false;
  if (value.to && day > value.to) return false;
  return true;
}

/**
 * Реестр фильтруемых полей задач (стандарт списков): стадия, роль («я —
 * ответственный/постановщик/соисполнитель», модель «Все роли» Битрикс24),
 * ответственный, постановщик, приоритет, крайний срок; проект — где уместен
 * (в карточке проекта скрыт). В карточке сотрудника скрыт и ответственный.
 * Справочники (стадии, люди, проекты) — shared-хуки (I6).
 */
export function useTaskFilterDefs({
  projectVisible = true,
  assigneeVisible = true,
  deciderVisible = false,
  enabled = true,
}: {
  projectVisible?: boolean;
  assigneeVisible?: boolean;
  /** Пресет «Ждут моего решения» (#433) — только список задач: серверный
   *  срез существует лишь там, в чужих фидах фильтр был бы обманкой. */
  deciderVisible?: boolean;
  /** Отключает запросы справочников, когда фильтр задач не активен (#1749). */
  enabled?: boolean;
} = {}): FilterFieldDef<TaskListItem>[] {
  const { data: stages } = useTaskStages(undefined, { enabled });
  const { data: processTypes } = useAliveProcessTypes({ enabled });
  const { data: users } = useActiveUsersList({ enabled });
  const { data: projects } = useProjectsList({ enabled: enabled && projectVisible });
  const meId = useAuthStore((s) => s.user?.id);
  // Кастомные поля области «Задачи» — группой «Атрибуты» в конце панели (#431, Р8).
  const customDefs = useCustomFieldFilterDefs('task', customFieldValuesOf, { enabled });
  // Портфель — папка журнала «Проекты» (#559): срез всей папки в списке задач.
  const portfolioDef = usePortfolioFilterDef({
    projectIdOf: taskProjectIdOf,
    visible: enabled && projectVisible,
  });

  return useMemo(() => {
    if (!enabled) return [];
    const people = (users?.items ?? []).map((u) => ({
      value: u.id,
      label: u.displayName,
      avatarUrl: u.avatarUrl ?? null,
    }));
    const defs: FilterFieldDef<TaskListItem>[] = [
      {
        id: 'stage',
        label: ui.tasks.fieldStage,
        type: 'select',
        defaultVisible: true,
        // Межтиповой каталог (#378): подписи «Тип · Статус», чтобы статусы
        // разных маршрутов не сливались в один список.
        options: (stages ?? []).map((s) => ({
          value: s.id,
          label: s.typeName && s.typeId ? `${s.typeName} · ${s.name}` : s.name,
          ...(s.typeName && s.typeId ? { group: s.typeName, shortLabel: s.name } : {}),
        })),
        match: (t, v) => t.stage.id === v,
      },
      {
        id: 'systemState',
        label: ui.tasks.systemState,
        type: 'select',
        options: Object.entries(ui.tasks.stageStates).map(([value, label]) => ({ value, label })),
        match: (t, v) => t.stage.systemState === v,
      },
      {
        id: 'role',
        label: ui.tasks.roleLabel,
        type: 'select',
        simpleOnly: true,
        options: [
          { value: 'assignee', label: ui.tasks.roles.assignee },
          { value: 'creator', label: ui.tasks.roles.creator },
          { value: 'participant', label: ui.tasks.roles.participant },
          ...(deciderVisible ? [{ value: 'decider', label: ui.tasks.roles.decider }] : []),
        ],
        match: (t, v) =>
          v === 'assignee'
            ? t.assignee?.id === meId
            : v === 'creator'
              ? t.creator.id === meId
              : v === 'participant'
                ? t.participants.some((p) => p.id === meId)
                : // Решающего клиент не знает: список уже отфильтрован сервером.
                  true,
      },
      {
        id: 'creator',
        label: ui.tasks.creator,
        type: 'person',
        defaultVisible: true,
        options: people,
        match: (t, v) => t.creator.id === v,
      },
      {
        id: 'coexecutor',
        label: ui.tasks.participants,
        type: 'person',
        options: people,
        // Серверное условие по участникам-соисполнителям (поддерживает отдел/роль).
        match: () => true,
      },
      {
        id: 'observer',
        label: ui.tasks.watchers,
        type: 'person',
        options: people,
        // Серверное условие по наблюдателям (поддерживает отдел/роль, кейс владельца).
        match: () => true,
      },
      {
        id: 'awaiting',
        label: ui.tasks.awaitingLabel,
        type: 'person',
        options: people,
        // Серверное условие по `task_action_holders` (только текущие ожидающие `waiting`, #2018).
        match: (t, v) =>
          Boolean(
            t.awaiting?.members.some(
              (member) => member.state === 'waiting' && member.user.id === v,
            ),
          ),
      },
      {
        id: 'priority',
        label: ui.tasks.fieldPriority,
        type: 'select',
        options: Object.entries(ui.tasks.priority).map(([value, label]) => ({ value, label })),
        match: (t, v) => t.priority === v,
      },
      {
        id: 'deadline',
        label: ui.tasks.deadline,
        type: 'dateRange',
        defaultVisible: true,
        match: deadlineMatch,
      },
      {
        // Срез завершённых задач (#1319): по умолчанию «14 дн.» — снимается крестиком в 1 клик.
        id: CLOSED_SLICE_FIELD_ID,
        label: ui.tasks.stageStates.closed,
        type: 'select',
        defaultVisible: true,
        options: [
          { value: '14', label: filtersStrings.panel.closedSliceOption(14) },
          { value: '30', label: filtersStrings.panel.closedSliceOption(30) },
          { value: '90', label: filtersStrings.panel.closedSliceOption(90) },
        ],
        // Фильтрация выполняется сервером через `filterTree` / `recentClosedDays`.
        match: () => true,
      },
      {
        id: 'completedAt',
        label: listSystemFieldLabel('task', 'completedAt'),
        type: 'dateRange',
        match: () => true,
      },
      {
        id: 'createdAt',
        label: listSystemFieldLabel('task', 'createdAt'),
        type: 'dateRange',
        match: () => true,
      },
      {
        id: 'title',
        label: listSystemFieldLabel('task', 'title'),
        type: 'text',
        match: () => true,
      },
      {
        id: 'number',
        label: listSystemFieldLabel('task', 'number'),
        type: 'numberRange',
        match: () => true,
      },
      {
        // Скрытое служебное поле: в панель не выводится; используется пресетом
        // «Просрочены» и счётчиком просрочки в шапке журнала задач.
        id: 'overdue',
        label: ui.tasks.overdueField,
        type: 'select',
        hidden: true,
        options: [{ value: 'yes', label: ui.filters.yes }],
        match: (t, v) => v !== 'yes' || isTaskOverdue(t, Date.now()),
      },
      {
        // Серверный охват «Все доступные» (#438), «Требует внимания» (#2028) и «Требует действия» (#1416):
        // включается пресетом или быстрым переключателем в шапке.
        id: 'scope',
        label: ui.tasks.scopeField,
        type: 'select',
        simpleOnly: true,
        options: [
          { value: 'my_unread', label: ui.tasks.presetAttention },
          { value: 'my_actions', label: ui.tasks.presetMyActions },
          { value: 'my_overdue', label: ui.tasks.summaryOverdue },
          { value: 'all', label: ui.tasks.scopeAll },
        ],
        match: () => true,
      },
      {
        // Тип задачи (#438, #1689): доступен в кнопке `TaskTypePicker` слева от поиска
        // и в быстром/расширенном фильтрах (`И / ИЛИ`, `≠`, `один из`).
        id: 'type',
        label: ui.tasks.fieldType,
        type: 'select',
        options: (processTypes ?? []).map((t) => ({ value: t.id, label: t.name })),
        match: (t, v) => t.type.id === v,
      },
    ];
    if (assigneeVisible) {
      defs.splice(2, 0, {
        id: 'assignee',
        label: ui.tasks.assignee,
        type: 'person',
        defaultVisible: true,
        options: people,
        match: (t, v) => t.assignee?.id === v,
      });
    }
    if (projectVisible) {
      defs.splice(assigneeVisible ? 4 : 3, 0, {
        id: 'project',
        label: ui.tasks.project,
        type: 'select',
        options: (projects?.items ?? []).map((p) => ({
          value: p.id,
          label: p.code ? `${p.code} ${p.name}` : p.name,
        })),
        match: (t, v) => t.project?.id === v,
      });
    }
    // Портфель — сразу за проектом: папка шире проекта, связь та же.
    if (projectVisible && portfolioDef) defs.splice(assigneeVisible ? 5 : 4, 0, portfolioDef);
    return [...defs, ...customDefs];
  }, [
    enabled,
    stages,
    processTypes,
    users,
    projects,
    meId,
    projectVisible,
    assigneeVisible,
    deciderVisible,
    customDefs,
    portfolioDef,
  ]);
}
