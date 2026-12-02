# Фича `kb` — модуль «База знаний»

Фронтенд корпоративных и проектных баз знаний Nodus (#1208, ADR-0059).

## Структура

- `api/` — фабрика ключей (`kb-keys.ts`), HTTP-клиент с multipart-загрузкой (`kb-api.ts`), хуки TanStack Query с оптимистичными обновлениями (`kb-queries.ts`), MSW-моки и parity-тест (`api/mocks/`).
- `lib/` — иконки и тона `--chart-1..6` (`kb-icons.ts`), построение и навигация по дереву (`kb-tree-utils.ts`).
- `components/`:
  - `kb-callout-extension.ts`, `kb-editor-toolbar.tsx`, `kb-slash-menu.tsx`, `kb-editor.tsx`, `kb-editor.css` — визуальный редактор Tiptap v3 + `@tiptap/markdown` с выносками GitHub Alerts, таблицами, чек-листами, вставкой картинок из буфера (`Ctrl+V`) и режимом исходного Markdown.
  - `kb-markdown-view.tsx` — безопасный ридер (`react-markdown` + `remark-gfm` + `rehype-sanitize`, без `rehype-raw`), якорные заголовки TOC и рендер только подтверждённых `nodus-file://` из вложений.
  - `kb-tree.tsx` — дерево папок и статей любой глубины с `@dnd-kit`, поиском и закреплением.
  - `kb-right-panel.tsx` — выдвижная панель оглавления TOC, метаданных, вложений и истории версий с восстановлением.
  - `kb-space-dialog.tsx` — диалог создания/настройки БЗ и матрицы прав корпоративной базы.
  - `kb-space-workspace.tsx` — универсальная рабочая зона (раздел `/kb` и `embedded`-режим вкладки проекта).
  - `kb-project-tab.tsx` — вкладка «База знаний» карточки проекта (собственная БЗ + ярлыки корпоративных справочников).
- `pages/kb-page.tsx` — экран `/kb` (`splitWindow: true`).
