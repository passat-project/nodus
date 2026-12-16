# Фича `reports` (Web)

Раздел **«Отчёты»** (`/reports`) и интеграция отчётов в карточки проектов (#1466, эпик #40, ADR-0058).
Построен поверх общего BI-движка `apps/web/src/shared/dashboard/` (используемого также на Главной `/home`).

## Структура

- `pages/reports-workspace-page.tsx` — сплит-окно: изменяемое по ширине дерево папок/отчётов слева + шапка `ReportHeader` + полотно `DashboardCanvas` справа; 4 вкладки (`Общие`, `Мои отчёты`, `Шаблоны`, `Права доступа`).
- `pages/reports-access-page.tsx` — матрица прав модуля (`reports.manage_shared`, `reports.manage_all`).
- `components/` — `report-tree-pane.tsx` (слот шеврона, встроенный фильтр, один `+`, ресайз ширины на едином `ResizableLeftPane` `220–460 px`), `report-tree-nodes.tsx` (узлы папок и отчётов с 100% кликабельностью), `report-tree-dnd.tsx` (`@dnd-kit/core` перенос по папкам и в корень без сдвига `Δy = 0px`), `report-tree-context-menu.tsx` (ПКМ-меню действий без кнопок `...`), `report-header.tsx` (без прыжка в режиме «Настроить»), `report-create-dialog.tsx` (каталог 20+ шаблонов с поиском), `report-folder-dialog.tsx`, `report-share-dialog.tsx`, `report-delete-dialog.tsx`.
- `api/` — HTTP-клиент (`reports-api.ts`), TanStack Query хуки с `keepPreviousData` (`reports-queries.ts`), лёгкий префетч (`reports-prefetch.ts`), MSW-моки для dev/тестов.

## Реалтайм

Подписка на `REPORT_AUDIENCE_EVENTS` в `shared/socket/report-invalidation.ts` инвалидирует `reportKeys.trees()`, `reportKeys.lists()`, `reportKeys.detail(id)` и `reportKeys.shares(id)` без перезагрузки страницы.
