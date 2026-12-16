# Фича notifications — web (#100, #189, #1199; ADR-0016/0017)

Живые обновления и глобальный Центр уведомлений на клиенте: кнопка-колокольчик
в единой правой группе утилит (`TopBar` и шапка любой карточки `SliderPanel`),
среднее парящее окно Центра по центру экрана поверх любых разделов и карточек,
индикация «число важных + точка фона», тосты двух видов, встроенный ридер
важных и безисточниковых уведомлений внутри окна Центра. Данные — журнал на
бэке (истина); WS только будит. Приоритеты `urgent/high/medium/low` — ось
важности, независимая от `kind` (ADR-0017).

## Многодевайсное прочтение (#771, #1624)

Своё `chat.message_read` (прочитал на другом устройстве) двигает бейдж/сводку
(`applyOwnReadEvent`), записывает серверный `readAt` в `ownReadWatermark`
(`syncOwnRead`), гасит тосты с `messageSeq <= upToSeq`, попапы оболочки
(`dismiss_popups` с watermark) и уведомления в Service Worker (`DISMISS_NOTIFICATIONS`).
Уже прочитанное по read-курсору не всплывает и из журнала (`dispatched`-гейт),
журнал/бейдж при этом обновляются; более новое непрочитанное не трогается.
Событие `notification.read` несёт `sourceType` — безусловное гашение тостов по
`sourceId` применяется только к не-чатным источникам (`sourceType !== 'conversation'`),
чтобы прочтение одного уведомления беседы не смывало более свежие сообщения.
В браузерном стеке `toast-store.ts` приоритет `urgent` защищён от вытеснения
обычными тостами (макс. 3, сначала вытесняются не-срочные). Уведомления о правках
несут `sourceUpdatedAt` и сравниваются с серверным `readAt` (без клиентского
`Date.now()`).

## Состав

- `model/open-notification.ts`: `calendar_event` ведёт в карточку встречи с ответом на приглашение, `resource_booking` — в карточку брони, `absence` (#1485) — в раздел `/company?view=absences&requests=inbox|mine&requestId=<id>` (напрямую и из ленты Центра, и при клике по тосту в `notification-toasts.tsx`). `task.deleted` — без карточки (источник удалён): уведомление открывается во встроенном ридере (#1545). Текущая вкладка сохраняется. Для источников календаря и ресурсов предусмотрено прочтение по открытию карточки.
- `api/notifications-api.ts` — query-хуки (`useNotifications`,
  `useInfiniteNotifications` с курсорной пагинацией `nextCursor` и поиском
  `?q=`, сводка, настройки DND), оптимистичная мутация `useReadNotification`
  (обновляет и обычные страницы, и infinite-кэш; история `'all'` не
  фильтруется). Массового «прочитать всё» и тихой галочки в списке нет:
  Центр — чистая сводка со ссылками.
- `components/bell-button.tsx` — кнопка-колокольчик (`NotificationsBellButton`)
  в `GlobalUtilities`: единый с мессенджером 4-уровневый `PriorityCountBadge`
  (`urgent` молния → `high` красный счётчик → `medium` серый счётчик → `low`
  тихая точка, #1511); один клик открывает/закрывает `NotificationsCenterDialog`.
- `components/notifications-center-dialog.tsx` — глобальное парящее окно
  Центра (`Dialog`, `z-[70]`, фиксированная высота `h-[min(78vh,640px)]`,
  ширина `740 px`): заголовок со счётчиком, переключатель `SegmentedControl`
  «Новые / История», поповер DND (`NotificationDndPopover`), строка серверного
  поиска `?q=` с debounce 200 мс, `NotificationsFeed` и встроенный
  `NotificationReader`. Первый `Esc` из ридера возвращает к списку (если
  открыли из списка), повторный закрывает окно.
- `components/notifications-feed.tsx` — вкладки-фильтры (#189, #1511: системные
  «Все»/«Срочные»/«Важные»/«Упоминания» + кастомные с ПКМ и окном `+`), режим «Новые»
  (группировка по источнику + свёрнутый `low`), режим «История» (вся история
  `filter=all`, прочитанные спокойно приглушены), кнопка догрузки «Показать ещё».
- `components/notification-dnd-popover.tsx` — быстрый переключатель «Не
  беспокоить» и интервал тихих часов (`GET/PATCH /notifications/settings`).
- `components/notification-reader.tsx` — встроенный просмотр важных (`urgent`)
  и безисточниковых уведомлений со стрелкой «К списку» (без редиректа на
  `/home`). Просмотр = прочтение (#244); «Перейти к источнику» закрывает
  Центр и открывает карточку сущности в стеке, а у маршрута процесса
  (правило отключилось, #448/#1110) — тип процесса на вкладке «Правила» с
  выбранным правилом (`?workflow=&rule=`).
- `components/notification-row.tsx` — строка сводки (аватар сотрудника с `avatarUrl`
  или смысловая иконка `NotificationKindIcon` для системных событий без автора;
  для чатов — автор · сообщение · беседа; для задач, писем, встреч, проектов,
  ресурсов и отсутствий — 2-строчная модель (#1626): сверху название объекта без
  кода `ПП-…`, снизу подробная причина + дата/автор + компактный глиф
  `NotificationKindGlyph`). Визуально в списке выделяется только `urgent` (чип
  «Срочно» с молнией `primary`); `high`/`medium`/`low` отображаются одинаково
  спокойными нейтральными точками. Клик закрывает Центр и открывает карточку
  источника (с прыжком к сообщению/треду).
- `components/notification-kind-icon.tsx` — карта смысловых иконок и тональных
  палитр темы «Инструмент» для всех типов событий (`NotificationKindIcon` и
  `NotificationKindGlyph`, #1110, #1238, #1626).
- `model/format-notification.ts` (реэкспорт из `shared/notifications/format-notification.ts`) —
  чистый форматер `presentNotification` для единообразного отображения карточек в
  Центре, веб-тостах, встроенном ридере и десктоп-попапах.
- `components/notification-toasts.tsx` — веб-тосты под топбаром; клик по
  сводной «Требуют внимания» открывает `NotificationsCenterDialog` поверх
  текущего экрана.
- `model/detail-store.ts` — состояние `centerOpen`, `notificationId`,
  `openedFromList`; полный сброс в `notifications-session.ts` при смене
  пользователя (AUD-005).
- `model/open-notification.ts`, `model/feed-tabs.ts`, `model/tabs-prefs-store.ts`,
  `model/group-notifications.ts`, `model/toast-store.ts`,
  `model/use-notification-sink.ts`, `model/use-pause-escalation.ts`.
