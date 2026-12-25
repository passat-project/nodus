# Модуль absences

График отсутствий сотрудников (#1097, ADR-0057): отпуска, больничные,
командировки и другие причины — периодами календарных дней. Источник статуса
«сотрудника нет на месте» для всего портала (значки и подсказки в выборе
людей, чатах, карточке сотрудника). Не-ядровой модуль за флагом `absences`
(I10): выключенный отвечает 404 как несуществующий.

## Контракты (`@nodus/contracts`)

- `absences/absence-types.ts` — закрытый каталог причин `ABSENCE_TYPES`
  (тон, табельный код, приоритет, открытый период, кто ставит,
  приватность) и общая грамматика дней: `absenceDayCount`, `absenceCovers`,
  `absenceOverlapDays`, `shiftAbsenceDate`, `pickPrimaryAbsence`,
  `publicAbsenceType` — одна на веб, моки и сервер.
- `absences/absence.schemas.ts` — `absenceSchema`, `absenceListSchema`,
  `listAbsencesQuerySchema`, `createAbsenceBodySchema`,
  `updateAbsenceBodySchema`, `createAbsenceResultSchema`,
  `currentAbsencesSchema`, `checkAbsencePeriod`.
- `absences/absence-access.ts` — грамматика прав `canAddAbsence`, `canEditAbsence`,
  `canApproveAbsence`, `canCreateConfirmedAbsence`, `canSeeAbsenceDetails`.
- `absences/absence-requests.schemas.ts`, `absences/absence-settings.schemas.ts`,
  `absences/absence-urgency.ts` — схемы окна «Заявки», 4-уровневых счётчиков,
  настроек ТК РБ и классификации срочности (`classifyAbsenceUrgency`, `computeEmployeeSeenTier`).
- `absences/vacation-adjust.ts` — `planVacationAdjust`: что сделать с отпуском
  под больничным (чистая функция).
- `events/absence-events.ts` — `ABSENCE_EVENTS`, `ABSENCE_BROADCAST_EVENTS`,
  `ABSENCE_AUDIENCE_EVENTS`.

## Маршруты (`/api/v1/absences`)

| Маршрут               | Право                             | Назначение                                                                                                                                                                  |
| --------------------- | --------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /`               | `directory.read`                  | График: `?from=&to=[&userId=][&includeDeactivated=true]` — отсутствия (без `rejected`, по умолчанию только `active`-сотрудники), задевающие окно (≤ 400 дней), одним срезом |
| `GET /current`        | `directory.read`                  | Кого нет сегодня и кто уходит в ближайшие 14 дней (только `confirmed`) — не больше строки на сотрудника                                                                     |
| `GET /history`        | `directory.read`                  | История изменений: `?from=&to=[&userId=][&action=create\|update\|delete\|approve\|reject]` (до 300 строк)                                                                   |
| `GET /scope`          | `directory.read`                  | Область зрителя: `{ all, subordinateIds, canApprove }` — для интерфейса                                                                                                     |
| `GET /counters`       | `directory.read`                  | 4-уровневые счётчики `{ buckets, inbox, mine, canApprove }` (без «Прогула»)                                                                                                 |
| `GET /requests`       | `directory.read` (+ `canApprove`) | Очередь заявок: `?tab=inbox\|mine&range=&status=&departmentId=&type=&search=&cursor=&limit=`                                                                                |
| `POST /requests/seen` | `directory.read`                  | Пометка просмотренных строк «Моих» (`{ ids }` или `{ all: true }`), `204`, без аудита                                                                                       |
| `GET /settings`       | `directory.read`                  | Настройки напоминаний и порогов по ТК РБ (`portal_settings` → `absences.settings`)                                                                                          |
| `PATCH /settings`     | `absence.manage` \|\| `approve`   | Обновление порогов и тумблера `notifyEmployee`, аудит + `Idempotency-Key`                                                                                                   |
| `POST /`              | `directory.read` + по записи      | Создать заявку (`planned`) или оформленное (`confirmed`, с правом); `vacationAdjust` для `confirmed`                                                                        |
| `POST /:id/approve`   | `absence.approve` + область       | Одобрить `planned`-заявку (`confirmed`, ст. 171 ТК РБ для `sick`), аудит + `Idempotency-Key`                                                                                |
| `POST /:id/reject`    | `absence.approve` + область       | Отклонить `planned`-заявку с обязательной причиной (`rejected`), аудит + `Idempotency-Key`                                                                                  |
| `PATCH /:id`          | `directory.read` + по записи      | Изменить даты, причину, статус, заместителя, комментарий (сотрудник не меняется)                                                                                            |
| `DELETE /:id`         | `directory.read` + по записи      | Удалить/отозвать доступную для правки запись                                                                                                                                |

`GET /` отвечает `{ items, nextCursor: null }`: график — календарный срез, а
не лента, поэтому окно отдаётся целиком (обоснование — ADR-0057).

## Правила

- **Кто ведёт и согласует** (проверяет сервис по записи, I8, #1485):
  - `absence.approve` — согласование заявок (`approve`/`reject`, очередь `inbox`, счётчики и кадровые уведомления) в пределах своей области (`absence.manage` или `absence.manage_subordinates`); системная роль «Кадровик» (`hr`) несёт `directory.read`, `absence.manage`, `absence.approve`. Право `absence.approve` исключено из дефолта «Администратора» (`ADMIN_EXCLUDED_PERMISSIONS`).
  - `absence.manage` — ведение всех записей (включая ручной `confirmed` и «Прогул»); `absence.manage_subordinates` — подчинённых по оргструктуре (`ORG_STRUCTURE_READER`).
  - Без `canCreateConfirmedAbsence` (`absence.manage` или `absence.approve` в области) сотрудник и руководитель создают записи только в статусе `planned` (иначе `403 ABSENCE_APPROVAL_REQUIRED`). Перевод существующей `planned`-заявки в `confirmed` через `PATCH /:id` для не-закрытых причин требует `absence.approve` в области (`canApproveAbsence`), пишет в историю `action: 'approve'` и шлёт `absence.approved`; для закрытой причины (`absenteeism`) — `autoSeen`, история `update`, без `absence.approved`. Одобренную (`confirmed`) и отклонённую (`rejected`) запись сотрудник сам менять/удалять не может (`canEdit` и `canApprove` в DTO считает сервер).
- **Причины** — закрытый каталог контрактов, не справочник: «Прогул» (`absenteeism`) ставит и меняет только `absence.manage`, исключён из заявок, счётчиков и напоминаний; постороннему приходит как `other`, комментарий — `null`.
- **Приватность**: комментарий, причина отказа (`decisionComment`), `decidedBy`/`decidedAt` и автор записи — только самому сотруднику и ведущим его отсутствия. В WS-событиях причин и комментариев нет.
- **Период и статусы**: календарные дни компании; конец не раньше начала; не длиннее 1100 дней; без даты окончания — только больничный (в т.ч. `planned`), не больше одного активного (`status <> 'rejected'`) на сотрудника (частичный UNIQUE-индекс, `409 ABSENCE_OPEN_ENDED_CONFLICT`). Статус `planned` («Запланировано») разрешён для всех 12 non-restricted причин; в `GET /current`, `ABSENCES_READER` и BI попадают только `confirmed`; `rejected` скрыт на графике `GET /` и виден в «Заявках» и «Истории».
- **Утренние напоминания (BullMQ `AbsenceRemindersJob`, #1485):** расписание `30 8 * * *` (`Europe/Minsk`) + идемпотентный startup-тик (`30 с`). Отключается флагом `NODUS_WORKERS_DISABLED` и фичефлагом `absences`. Использует атомарный `UPDATE ... WHERE status = 'planned' AND *_sent_at IS NULL` и настройки `absences.settings` (через порт `PORTAL_SETTINGS_STORE`).
- **Пересечения разрешены.** Больничный поверх трудового отпуска (ст. 171 ТК
  РБ): `vacationAdjust: 'extend'` продлевает отпуск на дни болезни, `'cut'`
  заканчивает его накануне болезни, `'none'` оставляет как есть — в одной
  транзакции с созданием (`planVacationAdjust` из контрактов — та же функция
  в моках веба), под advisory-локом сотрудника.
- **Статус дня**: из нескольких действующих отсутствий главное — по
  приоритету причины (больничный важнее командировки и отпуска). «Сегодня» —
  день по часовому поясу компании (`companyDate`).
- **Сотрудники**: отсутствие вносится действующему сотруднику; заместитель —
  действующий и не сам сотрудник (`422 ABSENCE_EMPLOYEE_INVALID`,
  `details { field, reason }`). Увольнение записи не удаляет.

- **Время**: `startTime`/`endTime` (`HH:MM`) — только для однодневного
  отсутствия, обе границы вместе и конец позже начала (`checkAbsenceTime`);
  `null` у обоих — весь день.
- **История** (`absence_history`): append-only снимки `before`/`after`,
  пишутся в транзакции изменения (создание, правка, удаление и сдвиг отпуска
  под больничным). Своя таблица, а не `audit_logs`: в аудите нет полей и
  «было → стало», а удаление не связать с сотрудником. Видимость — как у
  записей.
- **Правка периода** в интерфейсе всегда идёт через подтверждение
  «было → станет»: сервер принимает обычный `PATCH`, защита — от случайного
  жеста, а не от прав.

## Ошибки

`403 FORBIDDEN` (чужая запись / чужая очередь `inbox`), `403 ABSENCE_TYPE_NOT_ALLOWED`
(`details.type`), `403 ABSENCE_APPROVAL_REQUIRED` (попытка поставить `confirmed` без права),
`422 ABSENCE_EMPLOYEE_INVALID`, `422 ABSENCE_PERIOD_INVALID`
(`details.reason`: `end_before_start | open_end_not_allowed | too_long |
status_not_allowed | time_pair | time_range | time_multi_day`),
`409 ABSENCE_OPEN_ENDED_CONFLICT` (`details.absenceId`),
`409 ABSENCE_STATUS_CONFLICT` (повторное одобрение/отклонение не-`planned` записи).

## События

- **Broadcast (`PRESENCE_ROOM`):** `absence.created` / `updated` / `deleted` (`{ absenceId, userId }`) и `absence.settings_updated` (`{ updatedAt }`) — без приватных полей.
- **Адресные (`user:{id}`):** `absence.counters_changed` (`{ audience, reason?: 'seen' | 'reminder' }`, gateway вырезает `audience`).
- **Внутренние (только outbox → `AbsenceNotificationsHandler`, не WS):** `absence.requested`, `absence.requested_urgent`, `absence.approved`, `absence.rejected`, `absence.reminder`.
- Аудит: `absence.create | update | delete | approve | reject | settings_update` (`POST /requests/seen` аудит не пишет).

## Лимиты и границы

- Окно графика и истории ≤ 400 дней; комментарий и причина отказа ≤ 500 знаков; история ≤ 300 строк; страница `/requests` ≤ 100 строк (дефолт 50).
- Индивидуальные рабочие графики (#1099), приказы/Word (#444/#449), переадресация задач заместителю (#442), кнопки действий в колокольчике (И-045) и производственный календарь праздников РБ (#445) — вне модуля.

## Read-порт отсутствий (`ABSENCES_READER`, #38)

- `listWindowForUsers(userIds, fromDate, toDate, actor, tx?)` для планировщика встреч: только оформленные периоды в окне, включая часы. Закрытые причины маскируются по области зрителя; без `directory.read` или при выключенных «Отсутствиях» список пуст.
- Модуль экспортирует `AbsencesPortsModule` (`absences-ports.module.ts`, `ports/absences-reader.{port,provider}.ts`) с токеном `ABSENCES_READER` и методом `absentUserIdsNow(userIds, tx?)`.
- Потребитель — `ProjectRoleResolverService` модуля `projects` (источник роли «присутствующий сотрудник подразделения», ADR-0065 п.10): проверяет пересечение текущей даты с незакрытыми отсутствиями `absences` без прямого импорта таблиц (I3).
