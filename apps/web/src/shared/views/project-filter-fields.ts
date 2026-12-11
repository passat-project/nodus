import { useMemo } from 'react';
import type { ProjectListItem, ProjectStage } from '@nodus/contracts';
import { NO_PORTFOLIO_FILTER, ui } from '@nodus/contracts';

import { useProjectGroups, useProjectStages, useProjectTypes } from '../api/projects-list.js';
import type { FilterFieldDef, FilterValue } from './list-filters.js';
import type { FilterPreset } from './use-list-toolbar.js';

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
 *  дописываем название типа проекта в скобках для однозначного выбора (#856). */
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
  }));
}

/** Реестр фильтруемых полей журнала проектов (стандарт списков, #52, #856):
 *  портфель, тип, статус маршрута, архив, моя роль, видимость — серверные
 *  фильтры с курсорной пагинацией.
 *
 *  Портфель остаётся полем фильтра (панель, пресеты — сохранённый фильтр несёт
 *  папку), но ЧИПОМ в строке поиска не показывается: имя выбранной папки носит
 *  кнопка «Портфели» (вердикт владельца 13.11.2026) — журнал передаёт
 *  `hiddenChips={['portfolio']}`. */
export function useProjectFilterDefs(): FilterFieldDef<ProjectListItem>[] {
  const { data: groups } = useProjectGroups();
  const { data: types } = useProjectTypes();
  const { data: stages } = useProjectStages();

  return useMemo(
    () => [
      {
        id: 'portfolio',
        label: ui.projects.filterPortfolio,
        type: 'select' as const,
        options: [
          ...(groups ?? []).map((group) => ({ value: group.id, label: group.name })),
          // Папка журнала «Без портфеля» (#559): тот же сентинел, что у кнопки —
          // фильтр и папка показывают один срез.
          { value: NO_PORTFOLIO_FILTER, label: ui.projects.portfolioNone },
        ],
        match: (p: ProjectListItem, v: FilterValue) =>
          v === NO_PORTFOLIO_FILTER ? p.portfolio === null : p.portfolio?.id === v,
      },
      {
        id: 'typeId',
        label: ui.projects.fieldType,
        type: 'select' as const,
        options: (types ?? []).map((type) => ({ value: type.id, label: type.name })),
        match: (p: ProjectListItem, v: FilterValue) => p.type?.id === v,
      },
      {
        id: 'stageId',
        label: ui.projects.filterStatus,
        type: 'select' as const,
        options: stageOptionsOf(stages ?? []),
        match: (p: ProjectListItem, v: FilterValue) => p.stage.id === v,
      },
      {
        id: 'archived',
        label: ui.projects.filterArchived,
        type: 'select' as const,
        options: [
          { value: 'exclude', label: ui.projects.archivedOptions.exclude },
          { value: 'only', label: ui.projects.archivedOptions.only },
          { value: 'all', label: ui.projects.archivedOptions.all },
        ],
        match: (p: ProjectListItem, v: FilterValue) => {
          if (v === 'only') return p.archivedAt !== null;
          if (v === 'exclude') return p.archivedAt === null;
          return true;
        },
      },
      {
        id: 'role',
        label: ui.projects.filterRole,
        type: 'select' as const,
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
        // Скрытое служебное поле для быстрого переключателя и пресета «Требует внимания» (#1416).
        id: 'actionRequired',
        label: ui.projects.presetAttention,
        type: 'select' as const,
        hidden: true,
        options: [{ value: 'yes', label: ui.filters.yes }],
        match: (p: ProjectListItem, v: FilterValue) => v !== 'yes' || Boolean(p.requiresMyAction),
      },
    ],
    [groups, stages, types],
  );
}
