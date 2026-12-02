import { HomeDashboardPage } from '../features/home/pages/home-dashboard-page.js';

/**
 * Маршрут «Главная» (`/home`, #1201, эпик #40, ADR-0058):
 * корпоративный сайт-дашборд и BI-конструктор виджетов.
 * Лента уведомлений и `<NotificationReader />` живут в глобальном Центре
 * уведомлений оболочки (#1199).
 */
export function HomeRoute() {
  return (
    <div className="relative min-h-0 flex-1 overflow-y-auto">
      <HomeDashboardPage />
    </div>
  );
}
