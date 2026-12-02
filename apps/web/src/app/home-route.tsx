import { useHomeSummary } from '../features/home/api/home-api.js';
import { HomeDashboardPage } from '../features/home/pages/home-dashboard-page.js';

/**
 * Маршрут «Главная» (`/home`, #1199): презентативная корпоративная витрина
 * на живом агрегате `GET /home/summary`. Лента уведомлений перенесена в
 * глобальное окно Центра уведомлений по колокольчику; `/home` освобождён
 * под будущий редактируемый корпоративный сайт-дашборд (эпик #40).
 */
export function HomeRoute() {
  const home = useHomeSummary();
  return <HomeDashboardPage data={home.data} />;
}
