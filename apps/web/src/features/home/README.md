# features/home

Корпоративный сайт-дашборд и BI-конструктор виджетов Главной (`/home`, #1201,
эпик #40, ADR-0058) в теме «Инструмент» (светлая и тёмная).

## Архитектура

- **Страница:** `pages/home-dashboard-page.tsx` + `components/dashboard-toolbar.tsx` +
  `components/dashboard-dialogs.tsx` — строгие режимы **Просмотр (View)** и
  **Редактирование (Edit)** (кнопка-карандаш «Настроить» видна только держателям
  права `Permission.HOME_MANAGE`, выдаваемого в «Настройки портала → Права доступа»).
  На широких экранах (`≥ 2000px` рабочей зоны) в View-режиме тулбар показывает
  личный переключатель «Две колонки / Одна колонка» (`localStorage` ключ
  `nodus-home-wide-layout-v1`).
- **Сетка и клиентский адаптив:** `components/dashboard-grid.tsx` +
  `components/dashboard-adaptive-view.tsx` + `model/responsive-layout.ts` +
  `model/use-wide-layout-preference.ts` + `model/grid-layout-engine.ts` +
  `model/use-grid-pointer-interaction.ts` — 12-колоночный нативный CSS Grid +
  Pointer Events поверх единого документа компании:
  - в View-режиме реальная ширина рабочей зоны измеряется через `ResizeObserver`
    (`use-wide-layout-preference.ts`), автоматически выбирая режим: `stack`
    (`< 760px`, узкое окно / сплит-скрин — одна колонка в порядке чтения), `compact`
    (`760–1159px`, ноутбуки и масштабы 125–150% — ряды из ≥3 узких плиток `w <= 4`,
    такие как 4 KPI, перестраиваются в 2×2 по `w = 6` без обрезки заголовков),
    `single` (`1160–1999px` — 12 колонок на всю ширину мягкой рамы до `1960px`) или
    `dual` (`≥ 2000px`, 2K/Ultrawide — два сбалансированных по высоте 12-колоночных
    крыла рядом до `3200px` с выравниванием нижней кромки не-KPI виджетов);
  - в Edit-режиме всегда правится единая 12-колоночная модель (`max-w-[2280px]` с
    открытым инспектором, чтобы правая панель не сжимала сетку): `user-select: none`,
    перетаскивание за всю шапку виджета 1-в-1 под курсором (без кражи ширины
    заголовка — кнопки `⚙/⧉/🗑` вынесены в плавающую капсулу по hover/выбору),
    прямой swap, FLIP-анимация соседей (220ms на GPU), живой ресайз с per-kind
    минимумами (`minH = 2` для компактных KPI и баннера, `minH = 4` для графиков
    и списков), пресетами ширины и WCAG-сдвигом.
  - **Компактный KPI (`h <= 2`):** при минимальной высоте `kpi-widget.tsx` и
    `widget-frame.tsx` переключаются в однострочный режим (скрывают вторичную
    подпись, ставят дельту рядом с цифрой и уменьшают иконку до `28px`), чтобы
    элементы не обрезались снизу ни при каком масштабе ОС.
- **Кросс-фильтрация Power BI:** `model/cross-filter.ts` — клик по сектору/столбцу/строке
  рейтинга (и `Ctrl/Cmd + клик` для нескольких одновременных фильтров) фильтрует остальные
  виджеты полотна через `POST /home/widgets/query` с сохранением RBAC (I8).
- **Редактор:** `model/use-dashboard-editor.ts` (черновик, Undo/Redo до 30 шагов,
  защита от затирания при WS-обновлении ревизии), `components/widget-catalog-dialog.tsx`
  (каталог добавления) и `components/widget-inspector-panel.tsx` (выдвижной инспектор на
  фирменных `Select` из `@nodus/ui`). `model/widget-metric-text.ts` держит заголовок и
  подпись BI-виджета в соответствии с показателем (пользовательские тексты не
  перезаписываются) и чинит сохранённые раскладки с текстом другого показателя (#1231).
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
