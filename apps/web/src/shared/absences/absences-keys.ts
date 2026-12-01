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
  /** Срез графика за окно дат. */
  window: (from: string, to: string) => [...absencesKeys.windows(), from, to] as const,
  /** Все кэши отсутствий отдельных сотрудников (окно пересечений, карточка). */
  employees: () => [...absencesKeys.all, 'employee'] as const,
  /** Отсутствия одного сотрудника за окно (окно пересечений, карточка). */
  employee: (userId: string, from: string, to: string) =>
    [...absencesKeys.employees(), userId, from, to] as const,
  /** Журнал истории изменений отсутствий. */
  histories: () => [...absencesKeys.all, 'history'] as const,
};
