# Технологический стек (зафиксирован)

Выбор зафиксирован. Замена технологии — только через ADR. **Обновление версии внутри принятой технологии — НЕ ADR** (решение владельца, issue #8): применяется с обоснованием, записанным в этом файле, и зелёным CI. Критерии выбора: зрелость, качество поддержки ИИ-агентами, скорость разработки малой командой, open-source лицензии.

Читать: перед инициализацией любого пакета и перед добавлением зависимостей.

## Монорепозиторий

| Компонент | Выбор |
|---|---|
| Пакетный менеджер / оркестрация | pnpm 11 workspaces + Turborepo |
| Рантайм | Node.js 24 LTS (≥ 24.15 — требование schematics NestJS 12 для `nest generate`/`upgrade`; пин мажорки: `.node-version`) |
| Язык | TypeScript strict ~5.9 (TS 7 отложен: typescript-eslint peer `< 6.1`; пересмотр — при релизе typescript-eslint с поддержкой TS 7) |
| Качество | ESLint (с eslint-plugin-boundaries и лимитом размера файлов), Prettier, lint-staged + lefthook (хуки) + gitleaks (секреты) |
| Scope внутренних пакетов | `@nodus/*` (приватные, `workspace:*`, не публикуются в npm) |

## Фронтенд (`apps/web`)

| Компонент | Выбор | Комментарий |
|---|---|---|
| Фреймворк | React 19 + Vite | SPA. Next.js НЕ используется: портал за логином, SEO не нужен, интерактив решает |
| Стили | Tailwind CSS 4 + shadcn/ui | Своя дизайн-система в `packages/ui`; темы — только дизайн-токенами |
| Серверное состояние | TanStack Query | Оптимистичные мутации — штатный режим (I4) |
| Клиентское состояние | Zustand | Локальное UI-состояние, черновики, presence |
| Формы | zod (+ react-hook-form с первой формой под серверную валидацию) | zod-схемы общие с бэкендом через `@nodus/contracts`; простые формы — контролируемые компоненты, RHF «про запас» не держим (patterns.md «Формы — честный канон») |
| Роутинг | TanStack Router | Типобезопасный, code-splitting по модулям |
| Моки API | MSW (Mock Service Worker) | Фронт разрабатывается на моках поверх контрактов (ADR-0001) |
| Конвертер HTML→PDF | Gotenberg 8 (Chromium-роут) | Недоверенный HTML-текст письма в продукте не рендерится — только PDF-копией («Основной документ письма» #56, вердикт 28.10): конвертация в egress-изолированном контуре (`document-converter.port`, `/forms/chromium/convert/html`, A4) |
| Почта: приём | `imapflow` 2.x | IMAP-клиент общего ящика (#56, ADR-0035): readonly-операции за портом `MAIL_CLIENT`, IDLE-мгновенность с фолбэк-опросом, реконнекты решает сервис |
| Почта: разбор | `mailparser` 3.x + `parse5` 8.x (MIT) | Событийный разбор RFC822 (заголовки раньше вложений, дедуп Message-ID, кодировки windows-1251/koi8-r → UTF-8); WHATWG HTML5 AST-санитайзер на `parse5` (`scriptingEnabled: false`, ограниченный `treeAdapter`, fail-closed CSS-санитайзер) перед рендером тела письма в Gotenberg/Chromium (ADR-0035) |
| Почта: отправка | `nodemailer` 10.x | SMTP 587 STARTTLS с очередью BullMQ и повторами (транспорт #56 → #464) |
| Холст схем | `@xyflow/react` 12 (React Flow) | Единый движок редакторов схем: маршруты задач, «Схема маршрута», будущие схемы проектов (ADR-0022); только `base.css` + своя тема на токенах, свои слои раскладки и маршрутизации в `shared/flow` |
| BI-графики | `echarts` 6.1 (Apache ECharts) | Интерактивные графики корпоративной Главной и будущих отчётов (ADR-0058): tree-shaken `echarts/core` + `CanvasRenderer`, токены `--chart-1..6`, изолированы в ленивом чанке `/home` |
| Визуальный Markdown-редактор | Tiptap v3 (`@tiptap/react`, `@tiptap/markdown`, `@tiptap/starter-kit`, `@tiptap/extension-table`, `@tiptap/extension-list`, `@tiptap/extension-image`, `@tiptap/extensions`, MIT) | Единый WYSIWYG-редактор и рендер форматированного текста портала (ADR-0059, ADR-0063, #1208, #720): мессенджер и каналы, описания/результаты задач, описание проекта, База знаний, просмотр `.md`-файлов. Хранение — безопасный расширенный GFM Markdown (`++подчёркивание++`, `{c:tone}...{/c}`, `{bg:tone}...{/bg}` с закрытым белым списком 7 семантических токенов без `rehype-raw`); общее ядро в `apps/web/src/shared/rich-text/` |

## Бэкенд (`apps/api`)

| Компонент | Выбор | Комментарий |
|---|---|---|
| Фреймворк | NestJS 12 (адаптер Fastify) | Модульность из коробки; Fastify — выше throughput. ESM-only пакеты и Standard Schema-валидация (zod 4) совпадают с нашими выборами (аудит — issue #8) |
| Документация API | `@nestjs/swagger` 12 + `@fastify/static` (peer для UI на Fastify) | Спецификация из кода на `/api/docs` (I2, ADR-0006); схемы — zod-контракты через нативный Standard Schema, без классовых DTO |
| ORM / БД | Prisma 7 + PostgreSQL 18 | Миграции, типизация, агенты знают хорошо. Prisma 7 — последняя стабильная (8 — RC). PG 18: данные монтируются в `/var/lib/postgresql` — мажорные апгрейды через pg_upgrade --link |
| Кэш / очереди | Redis 8 + BullMQ | Фоновые задачи (превью, отчёты, дайджесты), pub/sub для WS-fanout |
| Доменные события | Redis Streams + таблица `events` в Postgres | Интерфейс EventBus; миграция на NATS позже без смены контрактов (I13) |
| WebSocket | Отдельный процесс `apps/gateway`, Socket.IO | Reconnect, rooms, ack из коробки; stateless |
| Аутентификация (MVP) | Собственная: email+пароль, Argon2id, JWT access (15 мин) + refresh (30 дней, ротация) | Интерфейс `AuthProvider`; Keycloak/LDAP — V2 за тем же интерфейсом |
| Файлы | S3: SILO (поддерживаемый форк MinIO от Pigsty, silo.pigsty.io; upstream архивирован в 2026 — ADR-0013) + таблица метаданных | Версионирование, превью-конвейер; тот же S3-API/MINIO_*-env, тег обновлять за релизами форка |
| Превью изображений | `sharp` 0.35 (prebuilt-бинарники, в контейнере api) | Ресайз/метаданные вложений-картинок: WebP-дериваты max-edge 800 через BullMQ-воркер (ADR-0015) |
| Просмотр офисных вложений | ONLYOFFICE Docs CE 9.4 (`onlyoffice/documentserver`) — контейнер-компаньон под compose-профилем `office`; интеграция JS API + JWT (ADR-0014) | Просмотр как в Битрикс24 (view-режим), правка + ко-эдитинг по праву контекста, версии файлов. Вендорозамяемо: Р7-Офис — тот же API. Внутренние вызовы api↔DS по compose-сети; наружу — корневые пути через nginx портала |
| Просмотр PDF (web) | `pdfjs-dist` 6 (воркер — vite-ассет, canvas-рендер) | PDF без сессии DS (спека #138); ленивые страницы, зум |
| Текст вложений для ИИ-ассистента | `unpdf` 2 (PDF.js для Node, MIT) + `mammoth` 1 (DOCX, BSD-2) | Извлечение текста PDF/DOCX на сервере в пределах прав сотрудника (ADR-0050, #922): без OCR, лимиты размера/страниц/знаков, кэш по версии файла; в HTTP-запросе ассистента, без BullMQ |
| Распознавание речи (STT) | GigaAM v3 от Сбера (`gigaam-v3-e2e-ctc`, контейнер `nodus_stt`, `vvpreo/up-and-run-stt:cuda12`) | Локальный self-hosted STT под compose-профилем `ai-stt` (#1241, I11/I13) за портом `STT_PROVIDER`; НЕ Whisper (Whisper на ПК владельца используется только как личный внешний инструмент транскрибации) |
| Конвертация превью | Gotenberg (LibreOffice headless) в отдельном контейнере | Конвейер производных (#139): PDF-копии для фолбэков |
| Выгрузка Excel | `write-excel-file` 4.x (MIT, ESM, Node + browser) | Серверная генерация `.xlsx` (#1121, ADR-0061): несколько листов, стили, ширины, закреплённые строки, `toBuffer()` → ответ с `Content-Disposition`; первый потребитель — опросы, дальше общий экспорт #446 |
| Поиск (MVP) | PostgreSQL full-text (русский словарь) + `pg_trgm` для нечёткого сходства | Реализовано #952 (ADR-0052): проекция `search_documents`, expression-GIN по функции `search_tsv`, три ноги (точная/FTS/триграммы), pre-filter видимости портами; индекс `pg_trgm` работает только с операторами `%`/`<%`, порог `word_similarity_threshold` ставится `SET LOCAL`; `pg_trgm` также подсказка контрагентов (#460). Векторный поиск (V3) — за интерфейсом VectorStore: старт на pgvector, переход на Qdrant по триггерам (корпус > 5–10 млн векторов / тяжёлая фильтрация / p95 > 100 мс); гибрид FTS+векторы — #272 |

## Десктоп-оболочка (`apps/desktop`, M17/#254, ADR-0019)

| Компонент | Выбор | Комментарий |
|---|---|---|
| Оболочка | Tauri 2 (Rust, пин ≥ 2.10) + WebView2 | Тонкий клиент: окно грузит удалённый портал, бандл веба не встраивается; Windows 10/11 only |
| Мини-UI оболочки | React + Vite + `@nodus/ui` | Экран подключения и попапы уведомлений; единственный допустимый общий пакет (I6) |
| Мост «веб↔оболочка» | Tauri IPC + dynamic-acl runtime capability | Права выдаются ровно origin'у портала; обратное направление — `eval` (ADR-0019) |
| Плагины | single-instance, deep-link (`nodus://`), updater (minisign), log, opener, window-state (ADR-0039), snap-layout (нативный flyout Snap Layouts Win11 для безрамочного окна, ADR-0055), clipboard-manager (rust-side запись буфера из команд моста, ADR-0055) | Официальные плагины Tauri; snap-layout — сторонний Hyph-M (ADR-0055); автозапуск Windows — нативный `autostart.rs` (`HKCU\Run` + `RegisterApplicationRestart`, #1493) |
| Установщики | NSIS (perUser, канал автообновления) + MSI/WiX (perMachine, GPO) | Обновления раздаёт сам портал (`/desktop/`, `NODUS_DESKTOP_DIR`), не GitHub (I11) |

## Тесты

| Уровень | Инструмент |
|---|---|
| Unit | Vitest |
| E2E (только критичные пути) | Playwright |
| Нагрузочные (перед пилотом) | k6 |

## Инфраструктура и деплой

| Компонент | Выбор |
|---|---|
| Деплой | Docker Compose (одна команда); демо — nginx в контейнере web (`infra/nginx/web.conf`) за Cloudflare Tunnel; прод — reverse proxy Caddy с автоматическим TLS (к пилоту) |
| Сервисы compose (полный профиль, прод/пилот) | `web, api, gateway, postgres, redis, minio, gotenberg, caddy, clamav, prometheus, grafana` |
| Сервисы compose (dev/демо-профиль) | `web, api, gateway, postgres, redis, minio, gotenberg` **+ `cloudflared`** (туннель к `nodus.by`); `caddy`, `clamav`, `prometheus`, `grafana` подключаются к пилоту (ADR-0002) |
| Среда разработки/демо | домашний сервер + Cloudflare Tunnel, домен `nodus.by` (см. ADR-0002) |
| CI | GitHub Actions: lint → typecheck → test → build |
| ADR | `docs/adr/NNNN-title.md` на каждое архитектурное решение |

## Почему не Go/Rust для бэкенда

На нагрузке 170–2000 пользователей узкое место — SQL и архитектура, а не язык. Единый язык TypeScript (фронт + бэк + контракты) даёт сквозную типизацию и удваивает скорость разработки с ИИ-агентами. Go остаётся опцией для точечных компонентов в будущем (WS-gateway при >50k одновременных соединений) — архитектура это позволяет (I13).
