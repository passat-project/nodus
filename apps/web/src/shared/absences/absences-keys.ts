import type { FilterGroup } from '@nodus/contracts';

/** Параметры фильтрации окна отсутствий (`GET /absences`, #1319, #1873). */
export interface AbsencesWindowFilter {
  filterTree?: FilterGroup;
  viewId?: string;
  includeDeactivated?: boolean;
}

/**
 * Фабрика ключей кэша отсутствий (patterns.md: ключи только через factory).
 * Всё под базовым `all`: событие `absence.*` инвалидирует префиксом и
 * статусы «кого сейчас нет», и открытые окна графика.
 */
export const absencesKeys = {
  all: ['absences'] as const,
  /** Чьи отсутствия ведёт текущий сотрудник. */
  scope: () => [...absencesKeys.all, 'scope'] as const,
  /** Статусы на сегодня — один запрос на портал. */
  current: () => [...absencesKeys.all, 'current'] as const,
  windows: () => [...absencesKeys.all, 'window'] as const,
  /** Срез графика за окно дат (и необязательный серверный фильтр). */
  window: (from: string, to: string, filter?: AbsencesWindowFilter) =>
    filter
      ? ([...absencesKeys.windows(), from, to, filter] as const)
      : ([...absencesKeys.windows(), from, to] as const),
  /** Все кэши отсутствий отдельных сотрудников (окно пересечений, карточка). */
  employees: () => [...absencesKeys.all, 'employee'] as const,
  /** Отсутствия одного сотрудника за окно (окно пересечений, карточка). */
  employee: (userId: string, from: string, to: string) =>
    [...absencesKeys.employees(), userId, from, to] as const,
  /** Журнал истории изменений отсутствий. */
  histories: () => [...absencesKeys.all, 'history'] as const,
  /** 4-уровневые счётчики «Заявок» (рейка, вкладка, кнопка «Заявки», #1485). */
  counters: () => [...absencesKeys.all, 'counters'] as const,
  /** Корень всех кэшей окна «Заявки» (`inbox` и `mine`, #1485). */
  requestsRoot: () => [...absencesKeys.all, 'requests'] as const,
  /** Конкретная выборка списка заявок (вкладка + фильтры). */
  requests: (params: Record<string, unknown>) => [...absencesKeys.requestsRoot(), params] as const,
  /** Настройки напоминаний и порогов по ТК РБ (`absences.settings`, #1485). */
  settings: () => [...absencesKeys.all, 'settings'] as const,
};
