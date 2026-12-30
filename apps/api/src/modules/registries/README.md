# Модуль `registries` (Реестры, #636)

Универсальные таблицы и справочники со своими строками (ADR-0037 п.9, ADR-0042 п.8–10).

## Назначение и границы

- **Таблицы БД:** `registries` (метаданные, права доступа `access_json`, форма строки `form_json`, колонка подписи, `code`/`customized_at`/`catalog_revision` для системного посева и флаг `append_only` для журналов с запретом физического удаления) и `registry_rows` (значения колонок в JSONB `custom_fields`, контекст создания `project_id`/`node_id`/`task_id`/`letter_id`).
- **Колонки реестра:** портальные атрибуты из `custom-fields` (`field_bindings.target_kind = 'registry_kind'`). Строка не копирует карточку: колонки-ссылки и формулы читают актуальные данные связанных записей (включая пересчёт по `ref_field` при обновлении и смене стадии задачи). Любой статус/состояние строки — обычный настраиваемый атрибут-список.
- **Видимость и права:**
  - Права у каждого реестра свои: `view`, `create`, `edit`, `delete` (общий доступ всем сотрудникам или роли/отделы/сотрудники); настройщик (`workflow.manage`) управляет структурой и настройками. При `appendOnly = true` физическое удаление (`DELETE`) запрещено всем (409 `REGISTRY_APPEND_ONLY`); статусы записей ведутся через обычные атрибуты-списки.
  - Контекстная видимость (`invoker-rights`): строки секретного проекта, осиротевшей папки, скрытой/личной/удалённой задачи и закрытого письма недоступны посторонним ни в списке (`= ANY($1::uuid[])`), ни в итогах/группировках, ни по прямому `GET` (404 без оракула), ни в выпадающем списке `lookup`, ни в CSV-экспорте, ни в ВПР; для не-настройщиков списки `roleIds`/`departmentIds`/`userIds` в `access` маскируются.

## Контракты и маршруты

- `GET /api/v1/registries/access-summary` — проверка доступности вкладки «Автоматизация → Реестры».
- `GET /api/v1/registries` / `GET /api/v1/registries/:id` — доступные пользователю реестры.
- `POST /api/v1/registries` / `PATCH /api/v1/registries/:id` / `POST .../(archive|restore)` — настройка (`workflow.manage`).
- `GET /api/v1/registries/:id/rows` — серверный список с keyset-пагинацией (10k+ строк), фильтром, сортировкой, группировкой, итогами и принудительной рамкой `scopeKind`/`scopeId` (#637).
- `GET /api/v1/registries/:id/rows/lookup` — поиск видимых строк для поля «ссылка на строку реестра».
- `GET /api/v1/registries/:id/rows/:rowId` — одна строка.
- `POST /api/v1/registries/:id/rows` — ручное добавление с выдачей счётчика (#630) и `Idempotency-Key`.
- `PATCH /api/v1/registries/:id/rows/:rowId` — правка колонок строки.
- `DELETE /api/v1/registries/:id/rows/:rowId` — удаление строки (запрещено при `appendOnly`, 409 `REGISTRY_APPEND_ONLY`; номер счётчика повторно не выдаётся).

## События и порты

- **События (outbox, `REGISTRY_EVENTS`):** `registry.created`, `registry.updated`, `registry.archived`, `registry.row_created`, `registry.row_updated`, `registry.row_deleted` (триггеры правил #448 с `via`).
- **Порты (`RegistriesPortsModule`):** `REGISTRY_READER` (включая `hasRowsForNode`, работающий независимо от флага `registries` для защиты от удаления непустых папок), `REGISTRY_FORMULA_VALUES`, `REGISTRY_STEP_WRITER` (шаги добавления с `saveToField`, изменения и удаления по ссылке или динамическим условиям), `REGISTRY_LIST_EXPORT_SOURCE`, `RegistryNumberHostProvider` (DiscoveryService).
- **События папок:** при `project.node_deleted` (`events/registry-formula-recalc.helpers.ts`) контекст `node_id` связанных строк реестра обнуляется для поддержания целостности ссылок.
- **Feature flag:** `registries` (включён миграцией по умолчанию); при выключении fail-closed блокируются также BI-провайдер `RegistriesDashboardProvider` (`module_disabled`) и запись из шагов процессов `RegistryStepWriterProvider` (404).
- **Оптимистичность на клиенте (I4):** правка настроек, архивация/восстановление реестра, правка и удаление строк обновляют кэш оптимистично с откатом при ошибке; создание реестра и строки ждёт серверного ответа (уникальный UUID и выдача серверного номера счётчика #630).
- **Фоновый пересчёт формул (#1431, #2061):** массовый пересчёт колонок/ВПР (`RegistryFormulaRecalcHandler`, включая реакцию на `calendar.work_calendar_changed` для формул с `ВЫХОДНОЙ(...)`) выполняется в BullMQ-очереди `registry-formula-recalc` (`events/registry-formula-recalc.queue.ts` + `registry-formula-recalc.worker.ts`, `concurrency: 1`) с `SAVEPOINT`-изоляцией каждой строки и keyset-пагинацией `ref`-ссылок; сброс кэша видимости (`RegistryAccessService.invalidateCache` с защитой эпохой `cacheEpoch`) и синхронизация перенесённых контекстов выполняются синхронно. При чтении и CSV-экспорте `RegistryRowsHydrator` прогревает `FORMULA_CELLS.stateFor(..., prefetchedHosts)` без N+1 запросов к строкам.
