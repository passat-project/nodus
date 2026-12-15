# @nodus/ui — дизайн-система Nodus

Единственный источник UI-примитивов и тем для `apps/web` (I6: общее — только
`@nodus/contracts` и `@nodus/ui`).

## Состав

- `src/components/` — компоненты shadcn/ui (base: radix, style: nova), добавляются
  CLI: `pnpm dlx shadcn@latest add <name> --cwd packages/ui`.
- `src/lib/utils.ts` — `cn()`.
- `src/styles/globals.css` — Tailwind 4 + дизайн-токены (тема как данные, §10.3
  ux-principles). Импортируется приложением: `@nodus/ui/globals.css`.

## Темы

Всё визуальное — только семантическими токенами (`bg-primary`, `text-muted-foreground`,
`bg-success-soft`...); зашивать значения в компоненты запрещено (контролируется стражем
`ui-standard.guard.test.ts`). Вариант оформления = набор CSS-переменных темы «Инструмент»:

- `:root` — светлая тема (дефолт: тёплый серый периметр `#F4F2F0`, лист `#FBFAF9`,
  поднятые карточки `node-card` `#FFFFFF` на углублённых колодцах колонок `board-column-well`);
- `[data-theme='dark']` — тёмная тема (`#0A0A0B` → `#121214`, поднятые карточки `#1A1A1E`
  над колодцем `#0B0B0D` с тонким верхним бликом);
- `[data-backdrop-kind='photo' | 'color']` — персональные фоны периметра на десктопе
  (размытые WebP-пейзажи с вуалью 42% или спокойные градиенты, парящий островок остаётся цельным).

Фирменные утилиты: `node-panel` (плоская панель), `node-card` (поднятая карточка канбана
и виджетов дашборда с `--surface-raised`, `--card-border` и `--card-shadow`),
`board-column-well` + `board-col-*` (колодцы колонок канбана), `optical-center`
(оптическое центрирование шрифта Onest), `frame-shadow` (контур мягкой рамы).

Переключение — атрибутами `data-theme` и `data-backdrop*` на `<html>` через `useThemeSync`
и переключатель «Оформление и тема» в топбаре (`apps/web/src/app/shell/theme-switcher.tsx`).

## Правила

- Новые примитивы — только через shadcn CLI (не рукописные копии).
- Компоненты фич живут в `apps/web/src/features/*/components`, здесь — только
  общие примитивы без доменной логики.
- Иконки — lucide-react; шрифт — Onest (self-hosted, `@fontsource-variable/onest`, I11).
- Tailwind — не ниже 4.3.4: в 4.3.4 исправлена генерация `group-*`/`peer-*`
  (`:is(:where(.group):has(A) &)` вместо `… *)`). На 4.3.3 `group-has-*` с
  субъектом `*` заставляет Chromium пересчитывать поддеревья групп на каждой
  вставке узла (gotcha `frontend.md`, «`:has()` на корне (и `group-has-*`)»).
  Версия общая для `apps/web`, `apps/desktop` и этого пакета — обновлять вместе.
