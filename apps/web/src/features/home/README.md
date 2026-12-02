# features/home

Корпоративный сайт-дашборд и BI-конструктор виджетов Главной (`/home`, #1201,
эпик #40, ADR-0058) в теме «Инструмент» (светлая и тёмная).

## Архитектура

- **Страница:** `pages/home-dashboard-page.tsx` + `components/dashboard-toolbar.tsx` +
  `components/dashboard-dialogs.tsx` — строгие режимы **Просмотр (View)** и
  **Редактирование (Edit)** (кнопка-карандаш «Настроить» видна только держателям
  права `Permission.HOME_MANAGE`, выдаваемого в «Настройки портала → Права доступа»).
- **Сетка:** `components/dashboard-grid.tsx` + `model/grid-layout-engine.ts` +
  `model/use-grid-pointer-interaction.ts` — 12-колоночный нативный CSS Grid +
  Pointer Events: в View-режиме чистый CSS Grid без JS-измерений; в Edit-режиме —
  `user-select: none`, перетаскивание за всю шапку виджета 1-в-1 под курсором с
  прямым обменом карточек местами (swap), FLIP-анимацией соседей (220ms на GPU),
  живым ресайзом за грани/уголок, пресетами ширины и WCAG-сдвигом.
- **Кросс-фильтрация Power BI:** `model/cross-filter.ts` — клик по сектору/столбцу/строке
  рейтинга (и `Ctrl/Cmd + клик` для нескольких одновременных фильтров) фильтрует остальные
  виджеты полотна через `POST /home/widgets/query` с сохранением RBAC (I8).
- **Редактор:** `model/use-dashboard-editor.ts` (черновик, Undo/Redo до 30 шагов,
  защита от затирания при WS-обновлении ревизии), `components/widget-catalog-dialog.tsx`
  (каталог добавления) и `components/widget-inspector-panel.tsx` (выдвижной инспектор на
  фирменных `Select` из `@nodus/ui`).
- **Каталог виджетов (`widgets/`):**
  - `kpi-widget.tsx` — KPI-плитка с динамикой к прошлому периоду и переходом;
  - `chart-widget.tsx` + `echarts-canvas.tsx` + `chart-options.ts` + `horizontal-bar-chart.tsx` —
    5 видов графиков на `Apache ECharts 6.1` (`bar`, `line`, `area`, `donut`) и единые
    кликабельные горизонтальные полосы (`horizontal_bar`) в палитре `--chart-1..6`;
  - `leaderboard-widget.tsx` — рейтинги с горизонтальными полосами и кросс-фильтрацией;
  - `corporate-widgets.tsx` + `static-widgets.tsx` — новости открытого канала мессенджера,
    «Кого нет сегодня», ближайшие дни рождения (без года рождения, #342) и баннер;
  - `widget-frame.tsx` — `React.memo`-рамка с изоляцией состояний загрузки/ошибки/отключённого модуля.
- **Слой данных:** `api/home-dashboard-api.ts` (`homeKeys` в `shared/api/home-keys.ts`,
  `keepPreviousData`, `AbortSignal`, дедупликация по каноническому ключу) +
  `api/mocks/home-handlers.ts` (паритет MSW с проверкой `Permission.HOME_MANAGE` и `409`).
- **Реалтайм:** `shared/socket/home-invalidation.ts` инвалидирует `homeKeys.dashboard()`
  по широковещательному событию `home.dashboard_updated`.
