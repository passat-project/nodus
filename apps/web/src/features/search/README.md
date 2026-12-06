# Фича search (веб)

Единое современное окно поиска по порталу (#952, #1253, #1259, #1264): `Ctrl+K` — цельный
воздушный центрированный диалог `min(900px, 94vw)` × `min(78vh, 700px)` без тяжёлого
сайдбара в стиле `nodus-ui-style` (светлая и тёмная темы), вдохновлённый лаконичной
полосой фильтров ClickUp.
API — `GET /api/v1/search`, контракт — `packages/contracts/src/search/search.schemas.ts`.

## Устройство окна `SearchCommand` (#1253, #1259)

- **Шапка (`search-header.tsx`):** крупная строка поиска (`17px`) с «вечным курсором»
  (`shared/chat/composer-focus`, `search:portal`) и стабильной лупой (спиннер только
  при задержке > 300 мс); компактный круглый `×` очистки (появляется только при
  непустом тексте); всегда фиолетовая (`primary`) кнопка действия **«✨ Умный поиск»**
  с иконкой слева и тактильным откликом (без `<kbd>` внутри самой кнопки и без
  `cursor-not-allowed`; запускает семантический поиск строго вручную — кликом по
  кнопке или хоткеем `Ctrl+Enter`, подсказка которого вынесена в подвал `SearchFooter`). В результатах умного поиска вокруг
  окна включается тонкая фиолетово-индиго градиентная окантовка `.search-smart-frame`.
  Закрытие окна — по `Esc` или клику мимо.
- **Полоса фильтров (`search-filter-bar.tsx`, `search-filters-popover.tsx`, `search-sort-popover.tsx`):**
  одна компактная горизонтальная строка под полем ввода — 6 круглых пилюль источников
  (`role="checkbox"`) с иконками и фасетами, разделитель `|`, выпадающие пилюли
  **«Фильтры»** (drill-down поповер в каноне `SectionLink/onBack`: «Проект» с живым
  поиском по шифру/названию и `ProjectIdentityIcon`, «Период» и сброс) и **«Сортировка»**
  («По совпадению» / «Сначала новые»).
- **Выдача (`search-command.tsx`, `search-results-list.tsx`, `search-hit-row.tsx`, `search-hit-badges.tsx`):**
  - карточка **«Лучшее совпадение» (Top Hit)** наверху при уверенном лидере в
    сортировке `relevance`;
  - плотные строки на всю ширину с фиксированной высотой первой строки (`h-5`, `Δh = 0px`),
    пометками источника (`[стр. N · скан]`, `[PDF]`, `[скриншот]`, `[голосовое]`, `[глава БЗ]`)
    и безопасной подсветкой сниппета (`snippet-text.tsx`, без HTML);
  - в умном поиске самым правым столбцом у кромки строки идёт **только**
    моноширинный бейдж коэффициента (`0.95`, `0.78`, `0.54`, `w-[46px]`, `Δx = 0px`)
    — правее коэффициента ничего нет; в обычном поиске справа показывается дата;
  - выразительное немерцающее пустое состояние (`SearchEmptyState`) с кнопкой
    «Сбросить фильтры» при активных фильтрах и отложенным скелетоном (`> 300 мс`).
- **Навигация (`lib/open-result.ts`):** карточки открываются через `openCardViaBridge`,
  сообщения — через `replaceTopMessengerCard` (с `stageMessengerNavigation` + `stageMessengerThread`,
  если верхняя карточка уже мессенджер) либо `openCardViaBridge` со сбросом/пристойкой треда +
  `jump-store` (гейтируется `useSurfaceVisible`), статьи БЗ — `/company/kb/pages/:id` с
  якорем `#<headingSlug>` (если найден конкретный раздел БЗ).

## Состояние и мок-мир

- `model/search-store.ts` — Zustand-стор (`open`, `query`, `types`, `projectId`,
  `period`, `sort`, `semanticAvailable`). Закрытие сбрасывает `query`; кеш `semanticAvailable`
  удерживается в сессии (не мигает при очистке/ошибках); выход/смена пользователя
  (`model/search-session.ts`, AUD-005) сбрасывает весь стор.
- `model/use-smart-search.ts` — `useDelayedFlag` (порог показа спиннеров/скелетонов > 300 мс) и
  `useStableSemanticFacets` (удерживает счётчики фасетов при переключении вкладок в `mode=semantic`).
- `api/search-api.ts` — `useSearchResults` (`useInfiniteQuery` с `options.enabled` и условным
  `placeholderData`, сбрасываемым при `enabled: false` или смене `conversationId`; для
  `mode=semantic` лимит `25`, `periodToFrom` переводит `day`/`week`/… в ISO-момент локальной
  полуночи в UTC), реэкспорт `searchHits`, `searchFacets`, `searchHint`, `searchMeta`.
- `api/mocks/search-mock.ts` + `search-handlers.ts` — полный паритет с API для
  `mode=semantic`, `spaceIds`, `relevanceScore`, `matchSource`, `matchMeta`.
