# features/home

Корпоративный сайт-дашборд и BI-конструктор виджетов Главной (`/home`, #1201,
эпик #40, ADR-0058) в теме «Инструмент» (светлая и тёмная).

## Архитектура

- **Страница:** `pages/home-dashboard-page.tsx` — строгие режимы **Просмотр (View)**
  и **Редактирование (Edit)** (кнопка-карандаш «Настроить» видна только держателям
  права `Permission.HOME_MANAGE`, выдаваемого в «Настройки портала → Права доступа»).
- **Сетка:** `components/dashboard-grid.tsx` — 12-колоночная адаптивная сетка
  `react-grid-layout@2.3.0` (`Responsive`, `useContainerWidth({ debounceTimeout: 100 })`,
  `verticalCompactor`); в View-режиме drag и resize отключены; в Edit-режиме есть
  быстрые пресеты ширины и шаги вверх/вниз (WCAG 2.5.7).
- **Редактор:** `model/use-dashboard-editor.ts` (черновик, Undo/Redo до 30 шагов,
  защита от затирания при WS-обновлении ревизии), `components/widget-catalog-dialog.tsx`
  (каталог добавления) и `components/widget-inspector-panel.tsx` (выдвижной инспектор).
- **Каталог виджетов (`widgets/`):**
  - `kpi-widget.tsx` — KPI-плитка с динамикой к прошлому периоду и переходом;
  - `chart-widget.tsx` — 5 видов графиков `recharts@3.11.3` (`bar`, `horizontal_bar`,
    `line`, `area`, `donut`) в палитре `--chart-1..6`;
  - `leaderboard-widget.tsx` — рейтинги с горизонтальными полосами (переработки, часы, проекты);
  - `corporate-widgets.tsx` — новости открытого канала мессенджера, «Кого нет сегодня»,
    ближайшие дни рождения (без года рождения, #342), быстрые ссылки и баннер;
  - `widget-frame.tsx` — `React.memo`-рамка с изоляцией состояний загрузки/ошибки/отключённого модуля.
- **Слой данных:** `api/home-dashboard-api.ts` (`homeKeys` в `shared/api/home-keys.ts`,
  `keepPreviousData`, `AbortSignal`, дедупликация по каноническому ключу) +
  `api/mocks/home-handlers.ts` (паритет MSW с проверкой `Permission.HOME_MANAGE` и `409`).
- **Реалтайм:** `shared/socket/home-invalidation.ts` инвалидирует `homeKeys.dashboard()`
  по широковещательному событию `home.dashboard_updated`.
