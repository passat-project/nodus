# Фича `kb` — модуль «База знаний»

Фронтенд корпоративных и проектных баз знаний Nodus (#1208, ADR-0059).

## Структура

- `api/` — реэкспорт фабрики ключей из `shared/api/kb-keys.ts` (`kb-keys.ts`, вынесена в `shared/api` для realtime-инвалидации `shared/socket/kb-invalidation.ts` без нарушения границ слоёв, #1709), HTTP-клиент с multipart-загрузкой (`kb-api.ts`), хуки TanStack Query с оптимистичными обновлениями и синхронной очисткой кэша дерева при архивации/удалении (`kb-queries.ts`), MSW-моки и parity-тест (`api/mocks/`).
- `lib/` — иконки и тона `--chart-1..6` (`kb-icons.ts`), построение, фильтрация, автовыбор статьи и сохранение ширины дерева (`kb-tree-utils.ts`).
- `components/`:
  - `kb-callout-extension.ts`, `kb-editor-toolbar.tsx`, `kb-bubble-menu.tsx`, `kb-slash-menu.tsx`, `kb-editor.tsx`, `kb-editor.css` — визуальный редактор Tiptap v3 + `@tiptap/markdown` с выносками GitHub Alerts, таблицами, чек-листами, вставкой картинок из буфера (`Ctrl+V`), режимом исходного Markdown и общими марками форматирования из `shared/rich-text` (подчёркивание, 7 цветов текста и 7 маркеров, ADR-0063, #720).
  - `kb-markdown-view.tsx` — безопасный ридер (`react-markdown` + `remark-gfm` + `remarkNodusRichText` + `rehype-sanitize` с белым списком `NODUS_RICH_TEXT_SANITIZE_SCHEMA`, без `rehype-raw`), якорные заголовки TOC и рендер только подтверждённых `nodus-file://` из вложений; легаси-ссылки `/kb/pages|spaces/<uuid>` нормализуются к канону `/company/kb/...` через общий `shared/lib/kb-page-link.ts` (его же использует парсер ассистента, #1561) — без `_blank` и корневого 404 (#1543).
  - `kb-tree-pane.tsx`, `kb-tree.tsx`, `kb-tree-branch.tsx`, `kb-tree-filter-menu.tsx` — ресайзабельная левая панель на едином `ResizableLeftPane` (`200–460px`, динамический потолок под окно, запоминается в `localStorage`) в стиле Мессенджера (`bg-card`, шапка `h-14` с поиском, компактным фильтром и `+`), блок «Закреплённое», дерево папок-контейнеров (модель Confluence/Obsidian: клик сворачивает/раскрывает ветку без сброса статьи, чистые отступы `+16px`/уровень со слотом шеврона), ПКМ-меню узлов (включая «Переименовать») и DnD (`@dnd-kit`, `pointerWithin`, `DragOverlay`, полноширинная зона сброса в корень на «Разделы и статьи» и снизу дерева).
  - `kb-article-header.tsx`, `kb-space-switcher.tsx`, `kb-space-overview.tsx` — шапка `h-14` с адаптацией через `@container`, переключателем базы знаний в начале хлебных крошек, спокойными некликабельными крошками папок и универсальным диалогом создания/переименования узла.
  - `kb-right-panel.tsx`, `kb-revisions-panel.tsx` — выдвижная правая панель оглавления TOC, метаданных, вложений и истории версий с предпросмотром и восстановлением.
  - `kb-space-dialog.tsx`, `kb-space-appearance-section.tsx`, `kb-space-access-section.tsx` — диалог создания/настройки БЗ (`sm:max-w-xl`, фирменные `@nodus/ui/components/select`) и матрицы прав корпоративной базы.
  - `kb-space-workspace.tsx`, `kb-workspace-guards.tsx`, `kb-error-state.tsx` — универсальная рабочая зона (вкладка `/company/kb` раздела «Компания» и `embedded`-режим вкладки проекта) со стабильной сессией редактора (`editorSessionSeq`, `editingBaseVersion`, автобаннер конфликта при WS-обновлении), защитой несохранённого черновика (`beforeunload`, `useBlocker`) и явными экранами ошибок (`403`/`404` vs `5xx` с повтором, #1709).
  - `kb-project-tab.tsx` — вкладка «База знаний» карточки проекта (собственная БЗ + ярлыки корпоративных справочников).
- `pages/kb-page.tsx` — экран вкладки `/company/kb` (`splitWindow: true`, грузится lazy-чанком из `app/company-route.tsx`).
