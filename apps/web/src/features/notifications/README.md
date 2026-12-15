# Фича notifications — web (#100, #189, #1199; ADR-0016/0017)

Живые обновления и глобальный Центр уведомлений на клиенте: кнопка-колокольчик
в единой правой группе утилит (`TopBar` и шапка любой карточки `SliderPanel`),
среднее парящее окно Центра по центру экрана поверх любых разделов и карточек,
индикация «число важных + точка фона», тосты двух видов, встроенный ридер
важных и безисточниковых уведомлений внутри окна Центра. Данные — журнал на
бэке (истина); WS только будит. Приоритеты `urgent/high/medium/low` — ось
важности, независимая от `kind` (ADR-0017).

## Многодевайсное прочтение (#771)

Своё `chat.message_read` (прочитал на другом устройстве) двигает бейдж/сводку
(`applyOwnReadEvent`) и гасит тосты с `messageSeq <= upToSeq`; попапы оболочки —
через `syncOwnRead` → `dismiss_popups` с watermark. Уже прочитанное по
read-курсору не всплывает и из журнала (`dispatched`-гейт), журнал/бейдж при
этом обновляются. Более новое непрочитанное не трогается. Уведомления о
правках несут `sourceUpdatedAt` — read-гейт их не глушит: сервер сам решает,
что сообщение было прочитано до правки.

## Состав

- `model/open-notification.ts`: `calendar_event` ведёт в карточку встречи с ответом на приглашение, `resource_booking` — в карточку брони, `absence` (#1485) — в раздел `/company?view=absences&requests=inbox|mine&requestId=<id>` (напрямую и из ленты Центра, и при клике по тосту в `notification-toasts.tsx`). Текущая вкладка сохраняется. Для источников календаря и ресурсов предусмотрено прочтение по открытию карточки.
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
- `components/notification-row.tsx` — строка сводки (аватар · выжимка ·
  источник · давность · единая с мессенджером метка важности: `urgent` чип
  «Срочно» с молнией `primary`, `high` красный чип «Важно», `medium`/`low`
  спокойные точки, #1511); клик закрывает Центр и открывает карточку источника
  (с прыжком к сообщению/треду). У системной записи «правило отключено» вместо
  аватара-заглушки — знак вида (`notification-kind-icon.tsx`, красный
  `CircleAlert`, #1110).
- `components/notification-toasts.tsx` — веб-тосты под топбаром; клик по
  сводной «Требуют внимания» открывает `NotificationsCenterDialog` поверх
  текущего экрана.
- `model/detail-store.ts` — состояние `centerOpen`, `notificationId`,
  `openedFromList`; полный сброс в `notifications-session.ts` при смене
  пользователя (AUD-005).
- `model/open-notification.ts`, `model/feed-tabs.ts`, `model/tabs-prefs-store.ts`,
  `model/group-notifications.ts`, `model/toast-store.ts`,
  `model/use-notification-sink.ts`, `model/use-pause-escalation.ts`.
