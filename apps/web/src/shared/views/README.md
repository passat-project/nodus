# shared/views — универсальная система фильтров, таблиц и панелей списков (#435, #1319)

Общий фронтовый слой для всех журналов, таблиц, канбана и графиков портала (12 сущностей).

## Основные модули

- `use-filter-workspace.ts` + `filter-workspace-helpers.ts` — единый хук серверного рабочего
  пространства фильтров (`GET /views/workspace`, личные `visibleFields`, закрепление скрепкой,
  личные и общие фильтры, откат колонок/полей карточек через `FilterColumnsBridge` с
  поддержкой `allowUiFields` для канбана и `columnsMode="card_fields"`, сброс `ext` при смене
  `scopeKey`, реакция на WS `views.company_filters_changed`, #1925).
- `filter-tree-codec.ts` — двусторонняя конвертация `FilterState` ↔ `FilterGroup` (включая
  булевые поля `booleanValue`, срез завершённых `closedSlice` и контроль лимита URL 4 096 байт).
- `list-toolbar.tsx` — единая строка инструментов списка (десктоп и мобилка): на десктопе
  строка поиска плавно сжимается по свободному месту (`flex-1 min-w-0 max-w-[28rem]`) без
  распирания шапки при открытии поповера, а при критичной тесноте слота (`< 140 px`, с
  гистерезисом возврата `≥ 160 px`, или при явном `compactSearch`) сворачивается в безбордерный
  значок лупы со счётчиком и полноразмерным полем поиска внутри раскрывающегося `WorkspaceFilterPanel`.
- `workspace-filter-panel.tsx` + `workspace-filter-rows.tsx` — компактный поповер фильтров:
  слева единый список «Фильтры» (готовые / общие / личные, скрепка, значок колонок, сохранение),
  справа только видимые поля (`+ Добавить поле`, корзинка скрытия, ссылки «Применить для всех»
  и «Расширенный фильтр»). При сохранении общего фильтра доступна галочка «Сделать фильтром
  по умолчанию для всех».
- `apply-defaults-dialog.tsx` + `apply-defaults-target.ts` — диалог «Применить для всех»:
  явно показывает закрепляемую цель (общий / повышение личного / готовый / сохранение
  несохранённых условий / явный сброс) и исключает молчаливый сброс дефолта в `null`.
  Кнопка скрывается внутри рамок проекта и реестра (`canCreateCompanyFilter`).
- `filter-field-control.tsx` + `filter-select-enhanced-control.tsx` + `filter-multi-select.tsx` +
  `filter-field-operators.tsx` + `filter-cascade-menu.tsx` + `filter-combobox.tsx` — контролы
  строк с единым кеглем `text-sm`, словами-операторами, множественным выбором для списковых
  полей (`in`/`not_in` через `FilterMultiSelect`, #1962), каскадным меню «Тип → Статусы»
  (`FilterCascadeMenu` с `hasCascadeGroups`, работает одинаково в `FilterCombobox` и
  `FilterMultiSelect` — быстрая панель и «Расширенный фильтр», #1661), `SubjectPicker` и
  `EntityRefFilterPicker`.
- `advanced-filter-dialog.tsx` + `advanced-filter-sidebar.tsx` + `advanced-filter-rules-builder.tsx`
  - `advanced-filter-rule-row.tsx` — большое окно «Расширенный фильтр» (конструктор `И / ИЛИ`
    до 2 уровней и ≤ 20 правил, сохраняемый охват `taskScope` «Включая задачи без моего участия»
    для журнала задач (#1962), Группировка, Итоги, экспорт CSV, сохранение и «Для всех»).
- `mobile-filter-panel.tsx` + `mobile-filter-workspace-presets.tsx` + `mobile-subject-picker-sheet.tsx`
  - `mobile-filter-field-enhanced.tsx` + `mobile-filter-range-fields.tsx` + `mobile-filter-subsheets.tsx`
    — полноширинная мобильная шторка фильтров (`< 768px`, цели ≥ 44px, вложенные листы с `overlay={false}`).
- Реестры полей по сущностям: `task-filter-fields.ts`, `project-filter-fields.ts`,
  `use-letter-filter-defs.ts`, `employee-filter-fields.ts` и профильные модули в `features/*`.

## Таблицы, колонки, скролл и закрепление (#937, #1490, #1836)

- `data-table.tsx`, `data-table-header.tsx`, `data-table-row.tsx`, `data-table-groups.tsx` —
  универсальная таблица журналов с внутренним листом `[data-table-sheet]` (`w-max min-w-full`),
  группировкой, итогами, переносом текста (`wrapText`) и перестановкой колонок (`column-reorder.ts`).
- `table-sticky.ts` — вычисление геометрии многоколоночного закрепления слева (`computeStickyColumnsLayout`,
  `useStickyColumns`, `useTableScrollAndSticky`), единая связка с `useBoardEdgeScroll`
  (`Shift + колесо`, автоскролл у края, боковые тени и кликабельные стрелки `EdgeHints`),
  защита узкого экрана (`MIN_SCROLL_VIEWPORT_PX = 200px`, `overflowedIds` для приглушённой булавки).
- `header-column-menu.tsx` — ячейка заголовка `HeaderFieldCell` (синяя булавка-индикатор,
  сортировка, `ColumnResizer`) и ПКМ-меню колонки (`Закрепить слева` / `Открепить`,
  `Подогнать ширину`, `Сбросить ширину колонок`, `Скрыть колонку`).
- `column-resizer.tsx`, `use-table-column-layout.ts`, `use-fitted-columns.ts` — ресайз всех
  колонок (включая последнюю) до `VIEW_FIELD_MAX_WIDTH = 1600`, плавный автоскролл у края окна,
  `Shift + drag` (перераспределение ширины с соседом справа без роста общей ширины) и
  Excel-автоподбор по двойному клику.
- `view-store.ts`, `use-view-fields.ts`, `view-settings.tsx`, `views-session.ts` — пользовательский
  персист настроек колонок (`nodus-views-v2:<userId>`, `pinned`, `width`, `order`, `tablePrefs.wrapText`),
  шестерёнка с булавками закрепления, переносом текста и прилипшим футером сброса.
