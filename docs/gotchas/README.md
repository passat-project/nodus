# Ловушки (Gotchas) — каталог по областям

Здесь живут только **неочевидные технические ловушки** стека, браузеров, ОС и общих механизмов Nodus, на которые следующий агент рискует наступить снова.

## Протокол работы с каталогом

- **Читай только свою область (не забивай контекст):** перед работой в области открывай **только** один файл из таблицы ниже; при непонятной ошибке делай `grep -r "<тема>" docs/gotchas/`. **Никогда не читай чужие файлы `docs/gotchas/` «на всякий случай».**
- **Подчищай по пути (правило бойскаута):** раз файл области уже в твоём контексте — если видишь запись, которая устарела, закрыта кодом/линтером или противоречит реальному коду, **удали или обнови её в том же коммите**.
- **Жёсткий фильтр записи (что сюда НЕ попадает):** не записывай свой баг (когда сам ошибся или недоразобрался), дневник отладки/раундов/дат/PR, историю «было/стало», продуктовые UX-каноны (их место — `.agents/skills/nodus-ui-style/`), локальную логику одного модуля (её место — `README.md` модуля) и ошибки, которые уже ловят TypeScript, ESLint или автогвард.
- **Обязательные шаги перед добавлением записи:**
  1. **Проверка первоисточником:** подтверди истинный механизм (Exa / Context7 / официальная документация / исходник библиотеки; для собственного инструментария — воспроизведение и ссылка на файл кода). Гипотезы по симптому записывать запрещено.
  2. **Кросс-поиск по приложению и `docs/gotchas/`:** сделай `grep` по коду (где ещё встречается этот паттерн) и по всему `docs/gotchas/` — расширяй существующую запись вместо дубля и сразу вычищай устаревшие записи по этой теме.
  3. **Плотность и лимиты (`pnpm gotchas:check`):** один пункт = 1–3 плотных предложения (ориентир ≤ 450 символов, жёсткий потолок 800), только актуальное состояние без истории. Файл области обязан целиком помещаться в один `Read` (**≤ 25 КБ**, жёсткий потолок 26 КБ) — подходит к пределу, режь по подтеме и обновляй таблицу ниже (новая область — от 3+ записей).

Универсальные ловушки хоста кратко дублируются в `AGENTS.md`; всё остальное живёт только здесь.

| Файл | Область |
| --- | --- |
| [docker-infra.md](docker-infra.md) | Docker, compose, nginx, Cloudflare, SILO/MinIO, ONLYOFFICE DS |
| [toolchain.md](toolchain.md) | Монорепо: pnpm, Turborepo, TypeScript, ESLint, Vitest/jsdom, CI |
| [backend.md](backend.md) | NestJS, Fastify, безопасность, Zod 4, файлы/медиа, события, BullMQ, ИИ |
| [database.md](database.md) | Prisma 7, PostgreSQL 18, миграции, транзакции, FTS и `pg_trgm` |
| [realtime.md](realtime.md) | WS-gateway, Socket.IO, Redis Streams, маршрутизация событий и эхо |
| [desktop.md](desktop.md) | Tauri 2, Rust, WebView2, Win32-фокус, мониторы, установщики |
| [frontend.md](frontend.md) | React 19, refs/эффекты, события/порталы, формы, роутинг, Vite, Tiptap, медиа/PDF |
| [frontend-radix.md](frontend-radix.md) | Radix UI: Popover, Dialog, Select, DismissableLayer, FocusScope, порталы |
| [frontend-layout.md](frontend-layout.md) | CSS, Tailwind v4, `tailwind-merge`, темы, раскладка Grid/Flex/`@container`, текст |
| [frontend-motion-svg.md](frontend-motion-svg.md) | Анимации/FLIP/WAAPI, растеризация, SVG/SMIL, DnD/канбан/таблицы, React Flow |
| [chat-feed.md](chat-feed.md) | Лента сообщений: `MessageScroller`, окно ленты, скролл-якоря, прыжки |
| [msw-query.md](msw-query.md) | TanStack Query v5, моки MSW, Zustand `persist` |
| [sandbox.md](sandbox.md) | Песочница `live-stack`, живые пробы Playwright, `nodus_night` |
| [windows-host.md](windows-host.md) | Хост разработки Windows, PowerShell, Git Bash (MSYS), worktree |
| [agent-tools.md](agent-tools.md) | Инструменты агента и shell (`ugrep`, worktree `cwd`, лимит 8191, `pipefail`) |
| [process-docs.md](process-docs.md) | Git, GitHub CLI (`gh`), Markdown/Prettier |
