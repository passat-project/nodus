# features/home

Корпоративный сайт-дашборд и BI-конструктор виджетов Главной (`/home`, #100, #1201,
#1466, эпик #40, ADR-0058) в теме «Инструмент» (светлая и тёмная).

## Архитектура

Фича `features/home` является тонким хостом вокруг общего BI-движка полотен
`apps/web/src/shared/dashboard/` (единого с разделом «Отчёты» и проектными
вкладками отчётов):

- **Страница и обёртка (`pages/home-dashboard-page.tsx`):** монтирует
  `DashboardCanvas` с `resetKey="home"`, передаёт права (`Permission.HOME_MANAGE`),
  колбэки сохранения/сброса и `runtime` (`queryHomeWidget`, `drilldownHomeWidget`,
  `uploadHomeMedia`, `resolveFileUrl`, `openDashboardEntityCard`, `exportHomeXlsx`,
  `sources`, `builderSchema`, `scopeContext: { kind: 'company' }`). При включённом
  модуле `reports` (`reportsAvailableForModules`) добавляет действие копирования
  раскладки Главной в «Мои отчёты» (`useCopyHomeToMyReports` → `POST /reports` с
  `copyFromHome: true`). Вспомогательный компонент приветствия —
  `components/home-greeting.tsx`.
- **Общий BI-движок (`apps/web/src/shared/dashboard/`):**
  - **Режимы View / Edit (`components/dashboard-canvas.tsx`,
    `components/dashboard-toolbar*.tsx`, `components/dashboard-dialogs.tsx`):**
    кнопка «Настроить» видна только держателям `Permission.HOME_MANAGE`;
  - **Сетка и клиентский адаптив (`components/dashboard-grid.tsx`,
    `components/dashboard-adaptive-view.tsx`, `model/responsive-layout.ts`,
    `model/grid-layout-engine.ts`, `model/use-grid-pointer-interaction.ts`,
    `model/use-width-preference.ts`):** 12-колоночный нативный CSS Grid + Pointer
    Events; в режиме просмотра на широких экранах (`≥ 1800px`) `useWidthPreference`
    даёт личный переключатель ширины `standard` | `full` (`localStorage` ключ
    `nodus-dashboard-width-override-v1:<userId>`) без старого режима «Две колонки»;
  - **Редактор и No-Code конструктор (`model/use-dashboard-editor.ts`,
    `components/widget-catalog-dialog.tsx`, `components/widget-inspector-panel.tsx`,
    `components/widget-inspector-builder*.tsx`, `components/widget-inspector-media.tsx`,
    `model/widget-metric-text.ts`):** черновик, Undo/Redo, защита от затирания при
    WS-обновлении ревизии, настройка пресетов/конструктора и медиа-элементов;
  - **Кросс-фильтрация и Drill-down (`model/cross-filter.ts`,
    `components/widget-drilldown-drawer.tsx`):** клик по элементу графика/рейтинга/сводной
    фильтрует соседние виджеты или открывает выдвижную панель записей
    (`POST /home/widgets/drilldown`) с переходом в карточки (`openDashboardEntityCard`);
  - **Каталог виджетов (`widgets/`):** 12 видов (`kpi`, `chart` — 15 типов
    Apache ECharts, `leaderboard`, `pivot`, `table`, `markdown`, `media` — 3 режима
    `single` | `carousel` | `grid`, `news_feed`, `absences_today`, `birthdays`, `calendar_today`,
    `banner`) в общей рамке `widget-frame.tsx`.
  - **Сегодня в календаре** (`calendar_today`, размер от 3×4): до пяти встреч и срочных броней, счётчик приглашений, переход к конкретной встрече или брони. При отключённом `calendar` скрыт. Ключ `homeKeys.widgetQuery()` позволяет обновлять расписание без перезагрузки остальных графиков.
- **Слой данных и медиа:** `api/home-dashboard-api.ts` (`homeKeys` в
  `shared/api/home-keys.ts`) — загрузка документа (`GET /home/dashboard`),
  источников (`GET /home/sources`), схемы конструктора (`useHomeBuilderSchema`),
  вычисление и детализация (`POST /home/widgets/query`,
  `POST /home/widgets/drilldown`), сохранение/сброс (`PUT /home/dashboard`,
  `POST /home/dashboard/reset`), серверный экспорт `.xlsx` (`exportHomeXlsx` →
  `POST /home/dashboard/export.xlsx`), загрузка изображений (`uploadHomeMedia` →
  `POST /home/media` в паре с `useSignedMediaUrls`, работает независимо от флага
  `reports`) и копирование в «Мои отчёты»; `api/home-api.ts` — старый агрегат
  `/home/summary`; `api/mocks/home-handlers.ts` — паритет MSW.
- **Реалтайм:** `shared/socket/home-invalidation.ts` инвалидирует
  `homeKeys.dashboard()` по широковещательному событию `home.dashboard_updated`.
