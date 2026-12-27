# Фича `reports` (Web)

Раздел **«Отчёты»** (`/reports`) и интеграция отчётов в карточки проектов (#1466, эпик #40, ADR-0058).
Построен поверх общего BI-движка `apps/web/src/shared/dashboard/` (используемого также на Главной `/home`).

## Структура

- `pages/reports-workspace-page.tsx` — сплит-окно: изменяемое по ширине дерево папок/отчётов слева + шапка `ReportHeader` + полотно `DashboardCanvas` справа; 4 вкладки (`Мои отчёты` первая и дефолтная для `/reports` → `/reports/my`, `Общие`, `Шаблоны`, `Права доступа`); для личного отчёта с рамкой `personal` выводит пилюлю `Только мои данные` (`toolbarLeftSlot`). На узкой рабочей зоне (< 960 px, включая мобильную оболочку) дерево скрывается из сплита и открывается шторкой «Папки и отчёты» (`components/reports-compact-nav.tsx`: `ReportsCompactBar` + `ReportsCompactTreeSheet`), вкладки раздела переключаются компактным селектом; в узкой шапке бейдж «Только вы» скрывается, чтобы не обрезать название. Раздел «Отчёты» добавлен в мобильное меню (`app/shell/mobile-menu-page.tsx`).
- `pages/use-report-preview-scope.ts` — расчёт `scopeContext` для превью отчёта (`personal` → `{ kind: 'personal' }`, `project`, `portfolio` с конкретным `portfolioId` или `{ kind: 'company' }` при «Все портфели», `company`).
- `pages/reports-access-page.tsx` — матрица прав модуля (`reports.manage_shared`, `reports.manage_all`); на узкой рабочей зоне (< 960 px) сверху показывает компактную панель переключения разделов (`ReportsCompactBar`), чтобы пользователь мог вернуться к отчётам.
- `pages/report-copy-title.ts` — маршруты вкладок, объединение групп дерева и безопасная сборка названия/тела копии отчёта (≤ 120 символов).
- `components/` — `report-tree-pane.tsx` (слот шеврона, встроенный фильтр, один `+`, ресайз ширины на едином `ResizableLeftPane` `220–460 px`, состояние ошибки с повтором), `report-tree-nodes.tsx` (узлы папок и отчётов с 100% кликабельностью), `report-tree-dnd.tsx` (`@dnd-kit/core` перенос по папкам и в корень без сдвига `Δy = 0px`), `report-tree-context-menu.tsx` (ПКМ-меню действий без кнопок `...`), `report-header.tsx` (без прыжка в режиме «Настроить»; бейдж приватности `Только вы` с замком для нерасшаренного личного отчёта при `sharesCount === 0`), `report-create-dialog.tsx` (каталог шаблонов с поиском, включая системный шаблон `sys-template-my-labor`, и выбор рамки данных `personal` по умолчанию в «Моих отчётах»), `report-folder-dialog.tsx`, `report-share-dialog.tsx` + `report-share-rules-list.tsx` (правила доступа и ограничение «Вся компания» для личных отчётов), `report-delete-dialog.tsx` (защита удаления шаблона до загрузки привязок).
- `api/` — HTTP-клиент (`reports-api.ts`), TanStack Query хуки с `keepPreviousData` (`reports-queries.ts`), лёгкий префетч (`reports-prefetch.ts`), MSW-моки для dev/тестов.

## Реалтайм

Подписка на `REPORT_AUDIENCE_EVENTS` в `shared/socket/report-invalidation.ts` инвалидирует `reportKeys.trees()`, `reportKeys.lists()`, `reportKeys.detail(id)` и `reportKeys.shares(id)` без перезагрузки страницы, а на `REPORT_EVENTS.DELETED` синхронно очищает локальный кэш и черновик отчёта. При переподключении WS и смене прав роли кэши отчётов и BI-виджетов инвалидируются в `shared/socket/socket-data-listeners.ts`.
