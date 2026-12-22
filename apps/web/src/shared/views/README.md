# shared/views — универсальная система фильтров, таблиц и панелей списков (#435, #1319)

Общий фронтовый слой для всех журналов, таблиц, канбана и графиков портала (12 сущностей).

## Основные модули

- `use-filter-workspace.ts` + `filter-workspace-helpers.ts` — единый хук серверного рабочего
  пространства фильтров (`GET /views/workspace`, личные `visibleFields`, закрепление скрепкой,
  личные и общие фильтры, откат колонок через `FilterColumnsBridge`, реакция на WS
  `views.company_filters_changed`).
- `filter-tree-codec.ts` — двусторонняя конвертация `FilterState` ↔ `FilterGroup` (включая
  булевые поля `booleanValue`, срез завершённых `closedSlice` и контроль лимита URL 4 096 байт).
- `list-toolbar.tsx` — единая строка инструментов списка (десктоп и мобилка); клик по любому
  месту строки поиска раскрывает `WorkspaceFilterPanel`.
- `workspace-filter-panel.tsx` + `workspace-filter-rows.tsx` — компактный поповер фильтров:
  слева единый список «Фильтры» (готовые / общие / личные, скрепка, значок колонок, сохранение),
  справа только видимые поля (`+ Добавить поле`, корзинка скрытия, ссылки «Применить для всех»
  и «Расширенный фильтр»). При сохранении общего фильтра доступна галочка «Сделать фильтром
  по умолчанию для всех».
- `apply-defaults-dialog.tsx` + `apply-defaults-target.ts` — диалог «Применить для всех»:
  явно показывает закрепляемую цель (общий / повышение личного / готовый / сохранение
  несохранённых условий / явный сброс) и исключает молчаливый сброс дефолта в `null`.
  Кнопка скрывается внутри рамок проекта и реестра (`canCreateCompanyFilter`).
- `filter-field-control.tsx` + `filter-field-operators.tsx` + `filter-cascade-menu.tsx` +
  `filter-combobox.tsx` — контролы строк с единым кеглем `text-sm`, словами-операторами,
  каскадным выбором статусов (`Тип → Статусы`), `SubjectPicker` и `EntityRefFilterPicker`.
- `advanced-filter-dialog.tsx` + `advanced-filter-sidebar.tsx` + `advanced-filter-rules-builder.tsx`
  - `advanced-filter-rule-row.tsx` — большое окно «Расширенный фильтр» (конструктор `И / ИЛИ`
    до 2 уровней и ≤ 20 правил, Группировка, Итоги, экспорт CSV, сохранение и «Для всех»).
- `mobile-filter-panel.tsx` + `mobile-filter-workspace-presets.tsx` + `mobile-subject-picker-sheet.tsx`
  - `mobile-filter-field-enhanced.tsx` + `mobile-filter-range-fields.tsx` + `mobile-filter-subsheets.tsx`
    — полноширинная мобильная шторка фильтров (`< 768px`, цели ≥ 44px, вложенные листы с `overlay={false}`).
- Реестры полей по сущностям: `task-filter-fields.ts`, `project-filter-fields.ts`,
  `use-letter-filter-defs.ts`, `employee-filter-fields.ts` и профильные модули в `features/*`.
