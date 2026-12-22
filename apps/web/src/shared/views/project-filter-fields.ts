import { useMemo } from 'react';
import type { ProjectListItem, ProjectStage } from '@nodus/contracts';
import { listSystemFieldLabel, NO_PORTFOLIO_FILTER, ui } from '@nodus/contracts';

import { useProjectGroups, useProjectStages, useProjectTypes } from '../api/projects-list.js';
import { useActiveUsersList } from '../api/users-list.js';
import { useCustomFieldFilterDefs } from '../custom-fields/filter-defs.js';
import { customFieldValuesOf } from '../custom-fields/queries.js';
import type { FilterFieldDef, FilterValue } from './list-filters.js';
import type { FilterPreset } from './use-list-toolbar.js';

/** Базовые видимые поля быстрого поповера Проектов по умолчанию (#1319). */
export const PROJECT_DEFAULT_VISIBLE_FIELDS: readonly string[] = [
  'type',
  'stage',
  'manager',
  'portfolio',
];

/** Служебные/отдельные query-параметры Проектов, не уходящие в `filterTree` (передаются своими параметрами URL). */
export const PROJECT_EXCLUDE_FROM_SERVER_TREE: ReadonlySet<string> = new Set([
  'scope',
  'role',
  'visibility',
  'actionRequired',
  'portfolio',
  'archived',
]);

/** Исключения для конструктора фильтра атрибута «Проект» (#1749): оставляем `archived` (boolean),
 *  убираем только контекстные фильтры текущего пользователя и портфель. */
export const PROJECT_ATTR_FILTER_EXCLUDE: ReadonlySet<string> = new Set([
  'scope',
  'role',
  'visibility',
  'actionRequired',
  'portfolio',
]);

/** Поисковая строка проекта: шифр (может отсутствовать) + название. */
export const projectSearchText = (p: ProjectListItem) => `${p.code ?? ''} ${p.name}`;

/** Встроенные пресеты проектов (левая колонка панели фильтра, #1416). */
export const projectBuiltinPresets: FilterPreset[] = [
  { id: 'attention', name: ui.projects.presetAttention, state: { actionRequired: 'yes' } },
  { id: 'mine', name: ui.projects.presetMine, state: { scope: 'mine' } },
  { id: 'managing', name: ui.projects.presetManaging, state: { role: 'manager' } },
  { id: 'open', name: ui.projects.presetOpen, state: { visibility: 'open' } },
  { id: 'secret', name: ui.projects.presetSecret, state: { visibility: 'secret' } },
  { id: 'archived', name: ui.projects.presetArchived, state: { archived: 'only' } },
];

/** Подписи опций стадий: если одинаковое имя встречается в разных типах,
 *  дописываем название типа проекта в скобках и задаём каскадную группу Тип → Статус (#856, #1319). */
function stageOptionsOf(stages: readonly ProjectStage[]) {
  const counts = new Map<string, number>();
  for (const stage of stages) {
    counts.set(stage.name, (counts.get(stage.name) ?? 0) + 1);
  }
  return stages.map((stage) => ({
    value: stage.id,
    label:
      (counts.get(stage.name) ?? 0) > 1 && stage.typeName
        ? `${stage.name} (${stage.typeName})`
        : stage.name,
    ...(stage.typeName && stage.typeId ? { group: stage.typeName, shortLabel: stage.name } : {}),
  }));
}

/** Реестр фильтруемых полей журнала проектов (стандарт списков, #52, #856, #1319):
 *  портфель, тип, статус маршрута, архив, руководитель, участник, шифр, название, дата создания,
 *  моя роль, видимость и кастомные атрибуты проектов (`cf.*`). */
export function useProjectFilterDefs(
  options: { enabled?: boolean; archivedBoolean?: boolean } = {},
): FilterFieldDef<ProjectListItem>[] {
  const enabled = options.enabled ?? true;
  const archivedBoolean = options.archivedBoolean ?? false;
  const { data: groups } = useProjectGroups({ enabled });
  const { data: types } = useProjectTypes(false, { enabled });
  const { data: stages } = useProjectStages({ enabled });
  const { data: users } = useActiveUsersList({ enabled });
  // Кастомные поля области «Проекты» — группой «Атрибуты» в конце панели (#1319).
  const customDefs = useCustomFieldFilterDefs('project', customFieldValuesOf, { enabled });

  return useMemo(() => {
    if (!enabled) return [];
    const people = (users?.items ?? []).map((u) => ({
      value: u.id,
      label: u.displayName,
      avatarUrl: u.avatarUrl ?? null,
    }));
    return [
      {
        id: 'portfolio',
        label: ui.projects.filterPortfolio,
        type: 'select' as const,
        simpleOnly: true,
        options: [
          ...(groups ?? []).map((group) => ({ value: group.id, label: group.name })),
          // Папка журнала «Без портфеля» (#559): тот же сентинел, что у кнопки.
          { value: NO_PORTFOLIO_FILTER, label: ui.projects.portfolioNone },
        ],
        match: (p: ProjectListItem, v: FilterValue) =>
          v === NO_PORTFOLIO_FILTER ? p.portfolio === null : p.portfolio?.id === v,
      },
      {
        id: 'type',
        label: ui.projects.fieldType,
        type: 'select' as const,
        options: (types ?? []).map((type) => ({ value: type.id, label: type.name })),
        match: (p: ProjectListItem, v: FilterValue) => p.type?.id === v,
      },
      {
        id: 'stage',
        label: ui.projects.filterStatus,
        type: 'select' as const,
        options: stageOptionsOf(stages ?? []),
        match: (p: ProjectListItem, v: FilterValue) => p.stage.id === v,
      },
      {
        id: 'archived',
        label: ui.projects.filterArchived,
        type: 'select' as const,
        ...(archivedBoolean
          ? {
              booleanValue: true,
              options: [
                { value: 'false', label: ui.customFields.value.no },
                { value: 'true', label: ui.customFields.value.yes },
              ],
            }
          : {
              simpleOnly: true,
              options: [
                { value: 'exclude', label: ui.projects.archivedOptions.exclude },
                { value: 'only', label: ui.projects.archivedOptions.only },
                { value: 'all', label: ui.projects.archivedOptions.all },
              ],
            }),
        match: (p: ProjectListItem, v: FilterValue) => {
          if (v === 'only' || v === 'true') return p.archivedAt !== null;
          if (v === 'exclude' || v === 'false') return p.archivedAt === null;
          return true;
        },
      },
      {
        id: 'manager',
        label: ui.projects.manager,
        type: 'person' as const,
        options: people,
        match: (p: ProjectListItem, v: FilterValue) =>
          typeof v === 'string' ? p.manager?.id === v : true,
      },
      {
        id: 'participant',
        label: listSystemFieldLabel('project', 'participant'),
        type: 'person' as const,
        options: people,
        // Серверное условие по участникам проекта (поддерживает отдел/роль).
        match: () => true,
      },
      {
        id: 'code',
        label: ui.projects.fieldCode,
        type: 'text' as const,
        match: (p: ProjectListItem, v: FilterValue) =>
          typeof v === 'string'
            ? (p.code ?? '').toLowerCase().includes(v.trim().toLowerCase())
            : true,
      },
      {
        id: 'name',
        label: ui.projects.fieldName,
        type: 'text' as const,
        match: (p: ProjectListItem, v: FilterValue) =>
          typeof v === 'string' ? p.name.toLowerCase().includes(v.trim().toLowerCase()) : true,
      },
      {
        id: 'createdAt',
        label: listSystemFieldLabel('project', 'createdAt'),
        type: 'dateRange' as const,
        match: () => true,
      },
      {
        id: 'role',
        label: ui.projects.filterRole,
        type: 'select' as const,
        simpleOnly: true,
        options: Object.entries(ui.projects.role).map(([value, label]) => ({ value, label })),
        match: (p: ProjectListItem, v: FilterValue) =>
          (p.myMembership.manager && v === 'manager') ||
          (p.myMembership.assistant && v === 'assistant') ||
          (p.myMembership.participant && v === 'participant') ||
          (p.myMembership.observer && v === 'observer'),
      },
      {
        id: 'visibility',
        label: ui.projects.filterVisibility,
        type: 'select' as const,
        simpleOnly: true,
        options: Object.entries(ui.projects.visibility).map(([value, label]) => ({
          value,
          label,
        })),
        match: (p: ProjectListItem, v: FilterValue) => p.visibility === v,
      },
      {
        // Серверный охват «Мои проекты» (#1416): заменил отдельный переключатель «Все / Мои».
        id: 'scope',
        label: ui.projects.presetMine,
        type: 'select' as const,
        hidden: true,
        options: [{ value: 'mine', label: ui.projects.presetMine }],
        match: () => true,
      },
      {
        // Скрытое служебное поле для быстрого переключателя и пресета «Требует действия» (#1416).
        id: 'actionRequired',
        label: ui.projects.presetAttention,
        type: 'select' as const,
        hidden: true,
        options: [{ value: 'yes', label: ui.filters.yes }],
        match: (p: ProjectListItem, v: FilterValue) => v !== 'yes' || Boolean(p.requiresMyAction),
      },
      ...customDefs,
    ];
  }, [enabled, archivedBoolean, groups, types, stages, users, customDefs]);
}

/** Реестр полей Проекта для конструктора `filterTree` в определении атрибута (#1749):
 *  `archived` представлен булевым полем «Нет / Да» 1-в-1 с `projectArchivedSql`. */
export function useProjectAttrFilterDefs(
  options: { enabled?: boolean } = {},
): FilterFieldDef<ProjectListItem>[] {
  return useProjectFilterDefs({ enabled: options.enabled ?? true, archivedBoolean: true });
}
