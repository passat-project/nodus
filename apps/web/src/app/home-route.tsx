import { HomeDashboardPage } from '../features/home/pages/home-dashboard-page.js';
import { NotificationReader } from '../features/notifications/components/notification-reader.js';

/**
 * Маршрут «Главная» (`/home`, #1201, эпик #40, ADR-0058):
 * корпоративный сайт-дашборд и BI-конструктор виджетов.
 * `<NotificationReader />` временно сохранён на маршруте до слияния #1199
 * (перенос Центра уведомлений в глобальное окно колокольчика), чтобы клики
 * по срочным уведомлениям из колокольчика и тостов продолжали открывать ридер.
 */
export function HomeRoute() {
  return (
    <div className="relative min-h-0 flex-1 overflow-y-auto">
      <HomeDashboardPage />
      <NotificationReader />
    </div>
  );
}
