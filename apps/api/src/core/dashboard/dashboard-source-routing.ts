import type { BiEntity, DashboardSourceKind, WidgetQueryBody } from '@nodus/contracts';

/** Маппинг сущности No-Code BI-конструктора в домен-источник провайдера. */
export function entityToSourceKind(entity: BiEntity): DashboardSourceKind {
  switch (entity) {
    case 'tasks':
    case 'time_entries':
      return 'tasks';
    case 'projects':
    case 'folders':
      return 'projects';
    case 'registry_rows':
      return 'registries';
    case 'letters':
      return 'correspondence';
    case 'transitions':
      return 'workflows';
    case 'users':
      return 'directory';
    case 'absences':
      return 'absences';
    case 'counterparties':
      return 'crm';
    case 'files':
      return 'files';
    case 'kb_pages':
      return 'kb';
  }
}

/** Определяет домен-источник по виду запроса виджета (`preset` или `builder`). */
export function resolveQuerySource(query: WidgetQueryBody): DashboardSourceKind {
  switch (query.kind) {
    case 'news_feed':
      return 'chat';
    case 'absences_today':
      return 'absences';
    case 'birthdays':
      return 'directory';
    case 'calendar_today':
      return 'calendar';
    case 'pivot':
    case 'table':
      return entityToSourceKind(query.builderQuery.entity);
    case 'kpi':
    case 'chart':
    case 'leaderboard':
      return query.builderQuery ? entityToSourceKind(query.builderQuery.entity) : query.source;
  }
}
