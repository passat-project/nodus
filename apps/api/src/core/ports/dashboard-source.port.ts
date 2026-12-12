import type {
  AuthUser,
  BiBuilderEntitySchemaMeta,
  BiBuilderRegistryOption,
  DashboardOpenChannel,
  DashboardSourceKind,
  DrilldownQueryBody,
  DrilldownResponse,
  WidgetQueryBody,
  WidgetQueryResult,
} from '@nodus/contracts';

/**
 * Контракт провайдера BI-источника Главной и раздела «Отчёты» (#1201, #1466, ADR-0012, ADR-0058).
 * Каждый доменный модуль-владелец реализует своего провайдера с instance-маркером
 * `readonly dashboardSourceKind` и регистрирует его в своём `*Module` (ровно один раз).
 * `DashboardSourceRegistry` собирает провайдеры через `DiscoveryService` без прямых
 * межмодульных импортов (I3/I6).
 */
export interface DashboardSourceProvider {
  /** Маркер домена-источника (проверяется `DashboardSourceRegistry`). */
  readonly dashboardSourceKind: DashboardSourceKind;

  /** Доступен ли источник сейчас (для отключаемых модулей I10 проверяет флаг). */
  isAvailable(): Promise<boolean>;

  /** Вычисляет один виджет (`preset` или `builder`) строго в рамках прав и видимости `actor` (I8). */
  execute(query: WidgetQueryBody, actor: AuthUser): Promise<WidgetQueryResult>;

  /** Вычисляет произвольный No-Code BI-запрос (`builderQuery`) поверх RLS `actor` (#1466). */
  executeBuilderQuery?(query: WidgetQueryBody, actor: AuthUser): Promise<WidgetQueryResult>;

  /** Возвращает реальные видимые записи за точкой/столбцом/ячейкой/KPI под RLS `actor` (#1466). */
  drillDown?(query: DrilldownQueryBody, actor: AuthUser): Promise<DrilldownResponse>;

  /** Возвращает метаданные доступных сущностей и полей для No-Code BI-конструктора (#1466). */
  describeSchema?(actor: AuthUser): Promise<BiBuilderEntitySchemaMeta[]>;

  /** Возвращает список доступных пользователю реестров для конструктора (реализует `registries`). */
  describeRegistries?(actor: AuthUser): Promise<BiBuilderRegistryOption[]>;

  /** Открытые каналы мессенджера (реализует только провайдер `chat`). */
  listOpenChannels?(actor: AuthUser): Promise<DashboardOpenChannel[]>;
}
