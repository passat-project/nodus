# #1195 — кадры живой проверки

Песочница `live-stack` (non-mock), окно 1440×900 / 1600×1200, шкала интерфейса штатная (1.25 → `1rem = 20px`).

| Файл | Что видно |
| --- | --- |
| `project-picker-form-light.png`, `project-picker-form-dark.png` | Окно создания задачи, пикер проекта: ширина списка ровно по полю-триггеру, фиксированная высота списка, поиск сверху, футер «Создать проект» |
| `people-picker-inline-light.png`, `people-picker-inline-dark.png` | Карточка задачи, выбор соисполнителей по «+»: инлайн-стандарт 22rem, поиск «Ночн», выбранные строки подряд с зазором `gap-0.5` (2.5px при 1.25) — не слипаются |
| `alignment-stand-light.png`, `alignment-stand-dark.png` | Стенд `/dev/ui` «Выравнивание»: Button `xs/sm/default/lg/icon-*`, CountBadge всех тонов и размеров (включая `99+`), Badge/NodeChip с точкой, инициалы, SegmentedControl `sm/md`, Select обычный и `sm`, триггер `EntityPickerPopover` |

## Живые замеры

- форма задачи: триггер **440 px → список 440 px**;
- инлайн-карточка: триггер **32.5 px → список 440 px** (22rem × 1.25);
- стенд, инлайн-пикер: триггер **79.86 px → список 440 px**, строка опции **42 px**, зазор текста 11/11 px;
- высота списка пикера фиксирована **16rem = 320 px**: фильтрация и пустой результат не меняют габарит; на низком экране поповер ограничен `max-h-(--radix-popover-content-available-height)` и список ужимается внутри доступной высоты, не уходя за край.

## Пиксельный скан стенда (dpr=3, Chromium, обе темы)

Симметрия = |gapTop − gapBottom|, px; для icon-кнопок дополнительно |gapLeft − gapRight|.

| Элемент | light | dark |
| --- | ---: | ---: |
| Button `xs` (текст) | 1.0 | 1.0 |
| Button `sm` (текст) | 0.0 | 0.0 |
| Button `default` (текст) | 0.0 | 0.0 |
| Button `lg` (текст) | 0.0 | 0.0 |
| Button `icon-xs` | 0.0 (0/0) | 0.0 (0/0) |
| Button `icon-sm` | 0.0 (0/0) | 0.0 (0/0) |
| Button `icon` | 0.0 (0/0) | 0.0 (0/0) |
| Button `icon-lg` | 0.0 (0/0) | 0.0 (0/0) |
| Иконки X / Check в `icon-sm` | 0.0 (0/0) | 0.0 (0/0) |
| CountBadge `xs` (1/8) | 1.0 | 1.0 |
| CountBadge `sm` (19) | 1.0 | 1.0 |
| CountBadge `md` (99 и `99+`) | 1.0 | 1.0 |
| Badge (вертикаль) | 1.0 | 1.0 |
| NodeChip (вертикаль) | 0.0 | 0.0 |
| SegmentedControl `sm` / `md` | 1.0 | 1.0 |
| Select обычный / `sm` (вертикаль) | 0.0 | 0.0 |
| Триггер `EntityPickerPopover` | 0.0 (0/0) | 0.0 (0/0) |

Все замеры в пределах допуска **≤ 1px**; значения сняты с живого DOM стенда (`data-align-item`, Playwright `getBoundingClientRect` при dpr=3). Горизонтальный перекос Badge/NodeChip и Select не считается: у чипов точка слева, у Select текст прижат влево, шеврон — справа.

Контрольные высоты (чётная сетка): Button `30/36/40/44`, CountBadge `18/20/24`, Badge/NodeChip `24`, SegmentedControl `24/36`, Select `40/36`.
