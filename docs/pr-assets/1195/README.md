# #1195 — кадры живой проверки

Песочница `live-stack` (non-mock), окно 1440×900 / 1600×1000, шкала интерфейса штатная (1.25 → `1rem = 20px`).

| Файл | Что видно |
| --- | --- |
| `project-picker-form-light.png`, `project-picker-form-dark.png` | Окно создания задачи, пикер проекта: ширина списка ровно по полю-триггеру, фиксированная высота списка, поиск сверху, футер «Создать проект» |
| `people-picker-inline-light.png`, `people-picker-inline-dark.png` | Карточка задачи, выбор соисполнителей по «+»: инлайн-стандарт 22rem, строки с зазором 2px, выбранные отмечены |
| `alignment-stand-light.png`, `alignment-stand-dark.png` | Стенд `/dev/ui` «Выравнивание»: Button `xs/sm/default/lg/icon-*`, CountBadge всех тонов и размеров, Badge/NodeChip, инициалы, Select обычный и `sm` |

## Живые замеры

- форма: триггер **440 px → список 440 px**;
- инлайн: триггер **32.5 px → список 440 px** (22rem × 1.25).

## Пиксельный скан стенда (dpr=3, Chromium, обе темы)

Симметрия = |gapTop − gapBottom|, px; для icon-кнопок дополнительно |gapLeft − gapRight|.

| Элемент | light | dark |
| --- | ---: | ---: |
| Button `xs` (текст) | 1.0 | 1.0 |
| Button `sm` (текст) | 0.0 | 0.0 |
| Button `default` (текст) | 0.0 | 0.0 |
| Button `lg` (текст) | 0.0 | 0.0 |
| Button `icon-xs` | 0.0 (7/7) | 0.0 (7/7) |
| Button `icon-sm` | 0.0 (10/10) | 0.0 (10/10) |
| Button `icon` | 0.0 (12/12) | 0.0 (12/12) |
| Button `icon-lg` | 0.0 (14/14) | 0.0 (14/14) |
| Иконки X / Check в `icon-sm` | 0.0 (10/10) | 0.0 (10/10) |
| CountBadge `xs/sm/md` (1/8/19/99+) | ≤ 1.0 | ≤ 1.0 |

Все замеры в пределах допуска **≤ 1px**; значения сняты с живого DOM стенда (`data-align-item`, Playwright `getBoundingClientRect` при dpr=3).
