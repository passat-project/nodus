import { useEffect } from 'react';
import { useNavigate } from '@tanstack/react-router';

import { HomeDashboardPage } from '../features/home/pages/home-dashboard-page.js';
import { useModuleEnabled } from '../shared/api/module-available.js';
import { useIsMobile } from '../shared/lib/use-mobile.js';

/**
 * Маршрут «Главная» (`/home`, #1201, эпик #40, ADR-0058):
 * на десктопе — корпоративный сайт-дашборд и BI-конструктор виджетов.
 * На мобильном (`< 768px`, вне Tauri) Главная отключена (вердикт владельца):
 * пользователь сразу перенаправляется в «Чаты» (либо «Задачи» / «Компания»).
 */
export function HomeRoute() {
  const isMobile = useIsMobile();
  const navigate = useNavigate();
  const chatEnabled = useModuleEnabled('chat', 'chat');
  const tasksEnabled = useModuleEnabled('tasks', 'tasks');
  const projectsEnabled = useModuleEnabled('projects', 'projects');
  const mobileStartTo = chatEnabled
    ? '/chat'
    : tasksEnabled
      ? '/tasks'
      : projectsEnabled
        ? '/projects'
        : '/company';

  useEffect(() => {
    if (!isMobile) return;
    // Сохраняем `?cards=` / `?occ=` при мобильном редиректе с Главной (W16-05).
    void navigate({ to: mobileStartTo, search: (prev) => prev, replace: true });
  }, [isMobile, mobileStartTo, navigate]);

  if (isMobile) return null;

  return (
    <div className="relative min-h-0 flex-1 overflow-y-auto">
      <HomeDashboardPage />
    </div>
  );
}
