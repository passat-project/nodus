import type {
  AuthUser,
  DashboardOpenChannel,
  DashboardSourceKind,
  WidgetQueryBody,
  WidgetQueryResult,
} from '@nodus/contracts';

/**
 * Контракт провайдера BI-источника Главной (#1201, ADR-0012, ADR-0058).
 * Каждый доменный модуль-владелец реализует своего провайдера с instance-маркером
 * `readonly dashboardSourceKind` и регистрирует его в своём `*Module` (ровно один
 * раз). `HomeModule` не импортирует чужие сервисы/таблицы — провайдеры собирает
 * `DashboardSourceRegistry` через `DiscoveryService` при старте приложения.
 */
export interface DashboardSourceProvider {
  /** Маркер домена-источника (проверяется `DashboardSourceRegistry`). */
  readonly dashboardSourceKind: DashboardSourceKind;

  /** Доступен ли источник сейчас (для отключаемых модулей I10 проверяет флаг). */
  isAvailable(): Promise<boolean>;

  /** Вычисляет один виджет строго в рамках прав и видимости `actor` (I8). */
  execute(query: WidgetQueryBody, actor: AuthUser): Promise<WidgetQueryResult>;

  /** Открытые каналы мессенджера (реализует только провайдер `chat`). */
  listOpenChannels?(actor: AuthUser): Promise<DashboardOpenChannel[]>;
}
