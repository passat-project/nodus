# Модуль `reports` (API)

Корпоративная BI-платформа отчётов и дашбордов Nodus (#1466, эпик #40, Дополнение ADR-0058).
Защищена фичефлагом `reports` (I10); ядровой движок BI (`core/dashboard/`) и медиа-доступ Главной (`HomeMediaFileAccessContributor`) продолжают работать независимо от флага.

## Структура

- `reports.repository.ts` — единственная точка доступа к таблицам `report_folders`, `reports`, `report_shares`, `report_favorites`, `report_files`, `report_personal_seeds` и `dashboards(scope='report')`.
- `reports-access.service.ts` / `reports-visibility.helper.ts` — расчёт прав (`canView`, `canEdit`, `canShare`, `canDelete`), SQL-фильтрация видимости ДО `take`, fail-closed для `shared`, запрет утечки чужих `personal` и секретных `project` даже для `reports.manage_all`.
- `report-folders.service.ts` / `report-folders.controller.ts` — дерево папок (≤ 5 уровней, `pg_advisory_xact_lock` против циклов A↔B, перенос детей вверх при удалении).
- `reports-query.service.ts` / `reports.service.ts` / `reports.controller.ts` — дерево, каталог, CRUD (квота 200 личных отчётов на сотрудника), копирование из шаблона/Главной, принудительная серверная рамка `scopeKind = 'personal'` («Только мои данные»), оптимистичная блокировка ревизии, шаринг (`sharesCount` только при `canShare`), избранное, BI-запросы, Drill-down и потоковый экспорт `.xlsx` с лимитом конкурентности и rate-limit.
- `reports-personal-seeder.service.ts` — атомарный ленивый автопосев стартового личного отчёта «Мои трудозатраты» на сотрудника («засев один раз» через `report_personal_seeds` `ON CONFLICT DO NOTHING`, не воскрешает удалённый пользователем отчёт, #1843).
- `reports-media.service.ts` — загрузка изображений в `FILE_STORAGE` (PNG/JPEG/WebP/GIF, ≤ 15 МБ, ≤ 100 на документ), гидратация подписей правил доступа и маршрутизация realtime-аудитории.
- `reports-file-access.provider.ts` / `reports-file-access.module.ts` — `@Global()`-контрибьютор `ReportsFileAccessContributor` (`fileAccessContext = 'report_media'`).
- `reports-ports.module.ts` — реализация порта `REPORT_READER` для модуля `projects`.
- `reports-catalog.seeder.ts` — идемпотентный посев системных шаблонов и стартовых общих отчётов («засев один раз», ADR-0021).
- BI-конструктор (`core/lists/bi-query-*.ts`, `core/lists/bi-query-currency.ts`, `core/lists/bi-query-multi-split.ts`, `tasks-dashboard-specs.provider.ts`, `projects-dashboard-specs.provider.ts`, `correspondence-dashboard-builder.provider.ts`, #1616, #1843, #1897, #2040) — поддерживает системные колонки задач (`typeId`, `stageId`, `stageOutcome`, `creator`, `creatorDepartment`, `projectId` с подписью), 4-уровневую RLS для `time_entries` (сотрудник видит только свои списания, руководитель — подчинённых, ГИП — свои проекты, `task.view_all` — все видимые), колонки `time_entries` (`taskId`, `status`, `typeId`, `comment`, `dateOnly` в часовом поясе компании), длительности (`tasks.plannedHours`/`spentHours`, `time_entries.minutes`, кастомные поля `duration`, показатели `ind.*` длительности и 10 пресетных метрик времени) агрегируются в точных минутах с `valueFormat: 'duration_minutes'` (в UI — `2 ч 18 м`, в Excel — нативный `[h]:mm` на листах данных и `2 ч 18 м` в «Сводке», `where`-фильтры конструктора и `targetValue` сохраняют совместимость в часах, #2070), `money` с контролем валют (`warning: 'mixed_currencies'` при смешении и резолв кода единой валюты в `unit`/ячейках таблиц) и `project` с per-actor SQL-маскировкой `hiddenProjectIds` (I8), множественные кастомные поля (`settings.multiple` во всех загрузчиках BI, `LEFT JOIN LATERAL` с подсчётом `.cnt` и сохранением пустых в «Не указано», равномерное деление `SUM` на число выбранных элементов при группировке и фильтрации `projectId`/`customFilters`, склейка через `string_agg` с `WITH ORDINALITY` в табличных виджетах и фильтрация массивов в `customFilters`), выбор поля даты периода (`bq.dateField`), глобальные и кросс-фильтры (`query.filters`), а также календарные периоды (`today`, `yesterday`, `this_week`, `prev_week`, `this_year`, `prev_year` и пикер месяцев/годов).

## События (`REPORT_EVENTS`)

- `report.updated`, `report.deleted`, `report.folder_changed`, `report.access_changed`.
- В `apps/gateway` общедоступные события с `realtimeBroadcast: true` уходят в `presence` с суженным payload; личные и проектные — строго адресно по `audience`.
