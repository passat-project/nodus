import { Navigate } from '@tanstack/react-router';

import { useIsMobile } from '../shared/lib/use-mobile.js';
import { MobileMenuPage } from './shell/mobile-menu-page.js';

/** Маршрут «Меню» (`/menu`, #1283): только телефон, на десктопе — Главная. */
export function MenuRoute() {
  return useIsMobile() ? <MobileMenuPage /> : <Navigate to="/home" replace />;
}
