/**
 * Ключи кэша модуля «Главная» — CANONICAL в shared (#100, #1201):
 * - `dashboard()` — версионированный документ раскладки Главной;
 * - `sources()` — доступные источники BI, метрики и открытые каналы новостей;
 * - `widgetQuery(canonical)` — дедуплицированный результат одного BI-запроса
 *   (два виджета с одинаковым запросом делят один HTTP-вызов и кэш);
 * - `summary()` — прежняя сводка (обратная совместимость).
 */
export const homeKeys = {
  all: ['home'] as const,
  summary: () => [...homeKeys.all, 'summary'] as const,
  dashboard: () => [...homeKeys.all, 'dashboard'] as const,
  sources: () => [...homeKeys.all, 'sources'] as const,
  widgetQueries: () => [...homeKeys.all, 'widget-query'] as const,
  widgetQuery: (canonicalKey: string) => [...homeKeys.all, 'widget-query', canonicalKey] as const,
};
