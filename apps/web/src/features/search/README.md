# Фича search (веб)

Единое современное окно поиска по порталу (#952, #1253): `Ctrl+K` — крупный
центрированный диалог `min(1120px, 92vw)` × `min(84vh, 820px)` в стиле
`nodus-ui-style` (светлая и тёмная темы) с двухскоростным поиском
(`instant` ↔ `semantic`), сворачиваемой панелью источников и Баз знаний слева,
таблицей топовой выдачи по центру и сворачиваемым предпросмотром справа.
API — `GET /api/v1/search`, контракт — `packages/contracts/src/search/search.schemas.ts`.

## Устройство окна `SearchCommand` (#1253)

- **Шапка (`search-header.tsx`):** широкая воздушная строка поиска с «вечным
  курсором» (`shared/chat/composer-focus`, `search:portal`), кнопка-переключатель
  **«По смыслу (`Ctrl+Enter`)»** (мягкий индиго-контур в `semantic`, при
  `semanticAvailable: false` недоступна с тултипом), кнопки сворачивания панелей
  фильтров и предпросмотра, крестик (очистить непустой запрос / закрыть пустое).
- **Слева (`search-filter-rail.tsx`, 238–252px, сворачиваемая):** чекбоксы
  (`role="checkbox"`) всех 6 источников с живыми счётчиками-фасетами, вложенный
  список доступных корпоративных и проектных Баз знаний (`spaceIds` через
  `shared/api/kb-spaces-list.ts`), выбор проекта, период (любой / сегодня /
  неделя / месяц / квартал / год), сортировка и «Сбросить фильтры».
- **По центру (`search-command.tsx`, `search-hit-row.tsx`, `search-hit-badges.tsx`):**
  - карточка **«Лучшее совпадение» (Top Hit)** наверху при уверенном лидере в
    сортировке `relevance`;
  - плотные строки остальных результатов с пометками источника
    (`[стр. N · скан]`, `[PDF]`, `[скриншот]`, `[голосовое]`, `[глава БЗ]`) и
    безопасной подсветкой сниппета (`snippet-text.tsx`, без HTML);
  - моноширинный бейдж коэффициента релевантности (`0.95`, `0.78`, `0.54`) с
    цветовой градацией на токенах **строго в режиме `mode=semantic`**;
  - карточка-подсказка при 0 результатов в `instant` с кнопкой запуска `semantic`;
  - плашка при мягком откате `degradedToInstant: true`.
- **Справа (`search-preview-pane.tsx`, 262–316px, сворачиваемая на `lg+`):**
  расширенный фрагмент выбранного стрелками `↑/↓` результата, метаданные,
  кнопки «Открыть» и «Спросить ИИ по найденному» (через порт
  `shared/lib/assistant-bridge.ts`, без кросс-фичевых импортов, I6).
- **Навигация (`lib/open-result.ts`):** карточки открываются через `openCardViaBridge`,
  сообщения — мессенджер + `jump-store`, статьи БЗ — `/company/kb/pages/:id` с
  якорем `#<headingSlug>` (если найден конкретный раздел БЗ).

## Состояние и мок-мир

- `model/search-store.ts` — Zustand-стор (`open`, `query`, `mode`, `types`,
  `spaceIds`, `projectId`, `period`, `sort`, `filtersOpen`, `previewOpen`).
  Закрытие сбрасывает `query` и `mode: 'instant'`; выход/смена пользователя
  (`model/search-session.ts`, AUD-005) сбрасывает весь стор включая `spaceIds`.
- `api/search-api.ts` — `useSearchResults` (`useInfiniteQuery` с `keepPreviousData`,
  дебаунс 200 мс в `instant` и 450 мс в `semantic`, немедленный запуск по `Ctrl+Enter`),
  реэкспорт `searchHits`, `searchFacets`, `searchHint`, `searchMeta`.
- `api/mocks/search-mock.ts` + `search-handlers.ts` — полный паритет с API для
  `mode=semantic`, `spaceIds`, `relevanceScore`, `matchSource`, `matchMeta`.
