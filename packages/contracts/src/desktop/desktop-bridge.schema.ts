import { z } from 'zod';

/**
 * Протокол моста «веб-приложение ↔ десктоп-оболочка» (ADR-0019).
 * Направление «веб → оболочка» — команды `window.nodusDesktop.*` (Tauri IPC,
 * capability выдаётся ровно origin'у портала в рантайме). Направление
 * «оболочка → веб» — события `window.__nodusDesktopInvoke(type, payload)`
 * (eval из Rust). Оболочка не переносит токены и креды — только команды
 * дисплея и навигации. Rust-сторона зеркалит эти схемы вручную
 * (apps/desktop/src-tauri/src/bridge.rs — рассинхрон = баг).
 */

/** Запись реестра загрузок оболочки (#1038, #1358): помнит последние
 *  завершённые загрузки. Новая оболочка передаёт на веб только `id` без
 *  абсолютного пути ОС (`path` optional для совместимости со старыми клиентами);
 *  «Показать в папке» (`downloadReveal`) и «Открыть» (`downloadOpen`) резолвят
 *  идентификатор в путь внутри Rust и прогоняют его через гвард каталога «Загрузки». */
export const downloadEntrySchema = z.object({
  /** Ключ записи (uuid v4): уникален между запусками, совпадает с id события
   *  `download-started` / `download-progress` для бесшовной склейки строки. */
  id: z.string().uuid(),
  /** Имя файла (оболочка обрезает до 255 символов при создании). */
  fileName: z.string().trim().min(1).max(255),
  /** Абсолютный путь файла (только в устаревших версиях оболочки; новые не передают путь ОС). */
  path: z.string().max(32768).optional(),
  /** Успех загрузки: false — строка «Не удалось скачать» без действий. */
  success: z.boolean(),
  /** Момент завершения (unix epoch, мс) — переживает перезапуск. */
  finishedAtMs: z.number().int().min(0),
  /** Размер файла на диске (байты, #1358); необязателен для старых записей
   *  `downloads.json` и неуспешных загрузок. */
  sizeBytes: z.number().int().min(0).optional(),
});
export type DownloadEntry = z.infer<typeof downloadEntrySchema>;

/** Событие «оболочка → веб»: старт скачивания файла в WebView2 (#1358).
 *  Оболочка присваивает загрузке uuid и пушит его порталу — веб раскрывает
 *  единую панель «Загрузки» и крутит кольцо прогресса на кнопке `↓`. */
export const downloadStartedEventSchema = z.object({
  /** Идентификатор загрузки (uuid v4) — связывает старт, прогресс и финиш. */
  id: z.string().uuid(),
  /** Имя скачиваемого файла (обрезано до 255 символов). */
  fileName: z.string().trim().min(1).max(255),
});
export type DownloadStartedEvent = z.infer<typeof downloadStartedEventSchema>;

/** Событие «оболочка → веб»: живой процент скачивания (#1358) из WebView2
 *  (`BytesReceived / TotalBytesToReceive`). Шлётся только при смене целого
 *  процента 0..100. */
export const downloadProgressEventSchema = z.object({
  /** Идентификатор активной загрузки из `download-started`. */
  id: z.string().uuid(),
  /** Прогресс загрузки в процентах (0..100). */
  percent: z.number().int().min(0).max(100),
});
export type DownloadProgressEvent = z.infer<typeof downloadProgressEventSchema>;

/** Уровень приоритета всплывающего попапа в стеке оболочки (#1624):
 *  определяет порядок снизу вверх (`urgent` → `high` → `medium`) и политику
 *  вытеснения/очереди при заполнении 3 слотов. */
export const popupPrioritySchema = z.enum(['urgent', 'high', 'medium']);
export type PopupPriority = z.infer<typeof popupPrioritySchema>;

/** Запрос оболочке показать попап уведомления (стек право-низ, ADR-0019 п.4).
 *  Цель попапа — ровно ОДНА: беседа, письмо (#618), задача или проект (#1416);
 *  клик открывает источник в портале. */
export const popupPayloadSchema = z
  .object({
    /** Ключ дедупликации: id сообщения или уведомления журнала. */
    id: z.string().min(1).max(200),
    /** Беседа для «Открыть»/быстрого ответа (uuid). */
    conversationId: z.string().uuid().nullable().optional(),
    /** Письмо («Поступило письмо»): клик открывает карточку письма (#618). */
    letterId: z.string().uuid().nullable().optional(),
    /** Задача (уведомление по задаче): клик открывает карточку задачи (#1416). */
    taskId: z.string().uuid().nullable().optional(),
    /** Проект (уведомление по проекту): клик открывает карточку проекта (#1416). */
    projectId: z.string().uuid().nullable().optional(),
    /** Попап об ответе в трэде — корень трэда; клик раскрывает окно трэда (#300). */
    threadRootId: z.string().uuid().nullable().optional(),
    /** Заголовок попапа: имя автора или название беседы. */
    title: z.string().min(1).max(200),
    /** Аватар автора (абсолютный URL портала); пусто — графитовая заглушка. */
    avatarUrl: z.string().max(2000).optional(),
    /** Превью текста сообщения/уведомления. */
    preview: z.string().max(500),
    /** Превью — метка вложения («Фотография», #254): попап красит её акцентом. */
    previewAttachment: z.boolean().optional(),
    /** seq сообщения-причины (#771): оболочка гасит попапы с `seq <= upToSeq`
     *  при прочтении беседы на другом устройстве, более новые не трогает. */
    messageSeq: z.number().int().min(0).optional(),
    /** Важное (ADR-0016): попап висит до реакции, мигание критичное. */
    urgent: z.boolean(),
    /** Приоритет карточки в стеке (#1624); optional для совместимости со старой
     *  оболочкой (≤ 1.0.36 игнорирует неизвестное поле, новая выводит по `urgent`). */
    priority: popupPrioritySchema.optional(),
    /** Разрешён ли быстрый ответ из попапа (только личные/групповые беседы). */
    canReply: z.boolean(),
    /** Пользователь активно находится в этой же беседе (открутил ленту вверх):
     *  оболочка всегда схлопывает повторные сообщения беседы в один попап (#1460). */
    inActiveChat: z.boolean().optional(),
  })
  .refine(
    (p) => [p.conversationId, p.letterId, p.taskId, p.projectId].filter(Boolean).length === 1,
    {
      message: 'цель попапа ровно одна: conversationId, letterId, taskId или projectId',
      path: ['conversationId'],
    },
  );
export type PopupPayload = z.infer<typeof popupPayloadSchema>;

/** Причины решения гейта попапов (#811) — закрытый список: оболочка пишет их
 *  в свой лог, неизвестная причина = отказ (защита лога от инъекции). */
export const POPUP_DIAGNOSTIC_REASONS = [
  'not_shell',
  'invalid_payload',
  'own',
  'read',
  'not_active',
  'looking',
  'muted',
  'thread_wait',
  'sent',
  'rejected',
] as const;

/** Диагностика попапа (#811, веб → оболочка): решение гейта уходит в лог
 *  оболочки, чтобы пропущенный попап можно было разобрать без консоли.
 *  Только id/коды — текста сообщений и имён здесь нет и быть не может. */
export const popupDiagnosticSchema = z.object({
  messageId: z.string().max(100).nullable(),
  conversationId: z.string().max(100).nullable(),
  reason: z.enum(POPUP_DIAGNOSTIC_REASONS),
  /** Код уточнения (overlay/inactive/invalid_payload/title_empty/…). */
  detail: z.string().max(120).optional(),
});
export type PopupDiagnostic = z.infer<typeof popupDiagnosticSchema>;

/** Информация об оболочке для веб-приложения (диагностика, поддержка). */
export const shellInfoSchema = z.object({
  version: z.string().regex(/^\d+\.\d+\.\d+/),
  platform: z.string().min(1).max(30),
});
export type ShellInfo = z.infer<typeof shellInfoSchema>;

/**
 * Настройки плашки таймера (#1049) в payload состояния — РАЗРЕШЁННЫЕ
 * (дефолты применены, оба поля обязательны). Личная настройка сотрудника
 * в ui prefs хранится частичной (`timerWidgetPrefSchema`, оба поля
 * необязательны) — клиент моста дополняет дефолтами до этой формы:
 * `expanded` false (компакт — дефолт концепта), `showSeconds` false.
 */
export const timerWidgetSettingsSchema = z.object({
  /** Развёрнутый размер: имя задачи и стоп; false — компактная пилюля. */
  expanded: z.boolean(),
  /** Показывать секунды во времени (HH:MM:SS); false — HH:MM. */
  showSeconds: z.boolean(),
});
export type TimerWidgetSettings = z.infer<typeof timerWidgetSettingsSchema>;

/** Дефолты настроек плашки (#1049): компакт, без секунд — концепт 25.11. */
export const TIMER_WIDGET_DEFAULT_SETTINGS: TimerWidgetSettings = {
  expanded: false,
  showSeconds: false,
};

/**
 * Состояние плашки таймера для оболочки (#1049, веб → оболочка, команда
 * `setTimerWidgetState`): всё, что нужно always-on-top окну-плашке.
 * `null` — таймера нет, плашка скрыта. `elapsedSeconds` — полное учтённое
 * время на момент `updatedAt` (у paused-таймера не тикает); плашка дотикивет
 * локально от этого якоря, поэтому частые push не нужны — только смены
 * состояния/задачи/настроек/темы. Тема дублируется из приложения (попапы
 * получают её тем же путём): Rust-сторона при показе подменяет своей —
 * она authority для окон оболочки.
 */
export const timerWidgetStateSchema = z.object({
  /** Id открытой записи времени — действия плашки ссылаются на неё. */
  entryId: z.uuid(),
  /** Задача таймера: клик по имени открывает карточку. */
  task: z.object({
    id: z.uuid(),
    number: z.number().int().min(0),
    title: z.string().min(1).max(500),
  }),
  /** Тикает или на паузе (пауза НЕ прячет плашку — жёлтая точка, «Продолжить»). */
  state: z.enum(['running', 'paused']),
  /** Полное учтённое время на момент updatedAt, секунды. */
  elapsedSeconds: z.number().int().min(0),
  /** Момент, которому соответствует elapsedSeconds (ISO datetime). */
  updatedAt: z.iso.datetime(),
  /** Тема приложения: плашка следует за ней, не за Windows. */
  theme: z.enum(['light', 'dark']),
  /** Разрешённые настройки размера/секунд. */
  settings: timerWidgetSettingsSchema,
});
export type TimerWidgetState = z.infer<typeof timerWidgetStateSchema>;

/**
 * Событие «оболочка → веб»: действие пользователя в плашке таймера (#1049).
 * Оболочка не знает семантики — пересылает намерение; права и мутации —
 * на веб-стороне (pause/resume/stop — команды таймера; open-task — карточка;
 * update-settings — личная настройка ui prefs). Поля сгруппированы общей
 * схемой: entryId обязателен для команд таймера, expanded/showSeconds —
 * только у update-settings.
 */
export const timerWidgetActionEventSchema = z
  .object({
    action: z.enum(['pause', 'resume', 'stop', 'open-task', 'update-settings']),
    /** Запись таймера, над которой действие (не требуется update-settings). */
    entryId: z.uuid().optional(),
    /** Новый размер — только update-settings. */
    expanded: z.boolean().optional(),
    /** Новый показ секунд — только update-settings. */
    showSeconds: z.boolean().optional(),
  })
  .refine((a) => a.action === 'update-settings' || typeof a.entryId === 'string', {
    message: 'entryId обязателен для действий таймера',
    path: ['entryId'],
  });
export type TimerWidgetActionEvent = z.infer<typeof timerWidgetActionEventSchema>;

/** Событие «оболочка → веб»: ответ из попапа (текст уже подтверждён пользователем). */
export const popupReplyEventSchema = z.object({
  id: z.string().min(1).max(200),
  conversationId: z.string().uuid(),
  text: z.string().min(1).max(4000),
});
export type PopupReplyEvent = z.infer<typeof popupReplyEventSchema>;

/** Событие «оболочка → веб»: открыть беседу (deep link `nodus://chat/<id>` или кнопка попапа).
 * threadRootId — клик по попапу об ответе в трэде раскрывает окно трэда (#300);
 * messageId — сообщение-причина клика (id попапа, у правок с префиксом `edit:`):
 * портал прыгает к нему и гасит непрочитанность (#1072). */
export const openConversationEventSchema = z.object({
  conversationId: z.string().uuid(),
  threadRootId: z.string().uuid().nullable().optional(),
  messageId: z.string().min(1).max(200).nullable().optional(),
});
export type OpenConversationEvent = z.infer<typeof openConversationEventSchema>;

/** Событие «оболочка → веб»: открыть письмо (клик по попапу «Поступило
 *  письмо», #618) — карточка письма поверх текущего раздела. */
export const openLetterEventSchema = z.object({
  letterId: z.string().uuid(),
});
export type OpenLetterEvent = z.infer<typeof openLetterEventSchema>;

/** Событие «оболочка → веб»: открыть задачу (клик по попапу задачи, #1416). */
export const openTaskEventSchema = z.object({
  taskId: z.string().uuid(),
});
export type OpenTaskEvent = z.infer<typeof openTaskEventSchema>;

/** Событие «оболочка → веб»: открыть проект (клик по попапу проекта, #1416). */
export const openProjectEventSchema = z.object({
  projectId: z.string().uuid(),
});
export type OpenProjectEvent = z.infer<typeof openProjectEventSchema>;

/** Событие «оболочка → веб»: открыть адрес портала — путь с запросом
 *  (`/chat/<id>?message=…`, `/tasks?cards=task:<id>`): deep link
 *  `nodus://open?url=<адрес портала>` из другой программы (#1126). Оболочка
 *  пропускает только адрес СВОЕГО портала и передаёт путь без origin; полный
 *  адрес, чужой origin, `//host` и `/api/` границу не проходят. */
export const openUrlEventSchema = z.object({
  url: z
    .string()
    .min(1)
    .max(2048)
    // Без пробелов и обратных слэшей: `/\\host` браузер читает как `//host`.
    .regex(/^\/(?!(\/|api\/))[^\s\\]*$/),
});
export type OpenUrlEvent = z.infer<typeof openUrlEventSchema>;

/**
 * Событие «оболочка → веб»: видимость окна (скрытие в трей может не менять
 * `document.hidden` в WebView2 — портал обязан знать, что он «в фоне»).
 */
export const shellVisibilityEventSchema = z.object({
  visible: z.boolean(),
});
export type ShellVisibilityEvent = z.infer<typeof shellVisibilityEventSchema>;

/**
 * Событие «оболочка → веб»: фокус главного окна (#770, ADR-0038). Свёрнутое
 * или перекрытое другим приложением окно — не «смотрит»: WebView2 может
 * оставлять вкладку видимой и сохранять `document.hasFocus()`, поэтому
 * модель внимания получает фокус от самой оболочки. `focused=false` при
 * сворачивании (`is_minimized`), `true` — при возврате фокуса/разворачивании.
 */
export const shellFocusEventSchema = z.object({
  focused: z.boolean(),
});
export type ShellFocusEvent = z.infer<typeof shellFocusEventSchema>;

/**
 * Событие «оболочка → веб»: активность пользователя на уровне всего ПК (#1316, #1516).
 * Оболочка опрашивает штатный таймер бездействия ОС (`GetLastInputInfo`, порог
 * 5 мин) и состояние сессии (`WTSQuerySessionInformationW`: блокировка `Win+L`
 * или отключение RDP сразу переводят в `active: false, locked: true`).
 * `active` управляет статусом присутствия («В сети / Отошёл») и запрещает
 * `userActive` при `active: false`; `locked: true` дополнительно принудительно
 * гасит `windowAttentive`/`userActive` даже на отключённой RDP-сессии.
 */
export const systemActivityEventSchema = z.object({
  active: z.boolean(),
  /** Сессия заблокирована (`Win+L`) или RDP отключён (необязательно для старых оболочек). */
  locked: z.boolean().optional(),
});
export type SystemActivityEvent = z.infer<typeof systemActivityEventSchema>;

/**
 * Состояние автообновления оболочки (пассивный поток #263): idle — обновления
 * нет/проверка не находила; downloading — скачивает; available — скачано и
 * ждёт решения пользователя (зелёная точка на кнопке «Скачать приложение»).
 */
export const shellUpdateStateSchema = z.object({
  status: z.enum(['idle', 'downloading', 'available']),
  version: z
    .string()
    .regex(/^\d+\.\d+\.\d+$/)
    .nullable(),
});
export type ShellUpdateState = z.infer<typeof shellUpdateStateSchema>;

/** Каталог типов событий моста «оболочка → веб» (расширяется). */
export const DESKTOP_BRIDGE_EVENTS = {
  popupReply: 'popup-reply',
  openConversation: 'open-conversation',
  openLetter: 'open-letter',
  openTask: 'open-task',
  openProject: 'open-project',
  shellVisibility: 'shell-visibility',
  shellFocus: 'shell-focus',
  /** Активность на уровне всего ПК и блокировка экрана (#1316): payload —
   *  `systemActivityEventSchema` (`{ active: boolean }`). */
  systemActivity: 'system-activity',
  updateState: 'update-state',
  /** Началось скачивание файла (#1358): payload — `downloadStartedEventSchema`. */
  downloadStarted: 'download-started',
  /** Прогресс активного скачивания (#1358): payload — `downloadProgressEventSchema`. */
  downloadProgress: 'download-progress',
  /** Загрузка завершилась (эпик #1038, #1358): payload — `downloadEntrySchema`,
   *  полная запись реестра (единая панель «Загрузки» портала живёт на ней). */
  downloadFinished: 'download-finished',
  /** Действие пользователя в плашке таймера (#1049): payload —
   *  `timerWidgetActionEventSchema` (pause/resume/stop/open-task/update-settings). */
  timerWidgetAction: 'timer-widget-action',
  /** Открыть адрес портала из другой программы (#1126): payload —
   *  `openUrlEventSchema` (путь с запросом; `nodus://open?url=…`). */
  openUrl: 'open-url',
} as const;
export type DesktopBridgeEventType =
  (typeof DESKTOP_BRIDGE_EVENTS)[keyof typeof DESKTOP_BRIDGE_EVENTS];

/**
 * Безрамочное окно оболочки (ADR-0055): строку панели рисует страница —
 * mini-UI на экране подключения и панель портала. Окно без системного
 * заголовка, кнопки окна идут командами моста (`windowMinimize` /
 * `windowToggleMaximize` / `windowClose`), DOM-id кнопки максимизации
 * фиксирован (`portal-window-maximize`) — по нему snap-плагин оболочки
 * навешивает нативный HTMAXBUTTON-оверлей (Win11 Snap Layouts).
 */
export const SHELL_PANEL_HEIGHT = 40;

/** Лимит `copyText` моста (символов, не байт) — зеркало Rust copy_text. */
export const COPY_TEXT_MAX_CHARS = 4096;

/**
 * Прямоугольник видимого поля ввода (`ChatComposer`), который десктопные попапы
 * не должны перекрывать (#1502). Координаты — в CSS-пикселях viewport'а главного
 * окна (`getBoundingClientRect()`), плюс `dpr` (`window.devicePixelRatio`) для
 * точного перевода в физические пиксели монитора. `null` — активных полей нет.
 */
export const popupAvoidRectSchema = z
  .object({
    left: z.number().finite().min(-10_000).max(50_000),
    top: z.number().finite().min(-10_000).max(50_000),
    right: z.number().finite().min(-10_000).max(50_000),
    bottom: z.number().finite().min(-10_000).max(50_000),
    dpr: z.number().finite().min(0.5).max(8),
  })
  .refine((r) => r.right > r.left && r.bottom > r.top, {
    message: 'прямоугольник зоны обхода должен иметь положительные ширину и высоту',
  });
export type PopupAvoidRect = z.infer<typeof popupAvoidRectSchema>;

/**
 * Приоритет бейджа десктоп-оболочки на панели задач и в системном трее (#1425, #2081):
 * три действенных уровня — `urgent` (фирменная молния без цифр), `important`
 * (красный счётчик) и `normal` (спокойный графитово-серый счётчик обычных сообщений).
 * Тихие (`quiet`) события бейдж не зажигают.
 */
export const desktopUnreadBadgePrioritySchema = z.enum(['urgent', 'important', 'normal']);
export type DesktopUnreadBadgePriority = z.infer<typeof desktopUnreadBadgePrioritySchema>;

/**
 * Состояние бейджа непрочитанных для панели задач Windows и системного трея (#1425).
 * Передаётся в мост `setUnreadBadge(count, priority)`; `null` снимает бейдж.
 */
export const desktopUnreadBadgeSchema = z.object({
  count: z.number().int().min(1).max(999_999),
  priority: desktopUnreadBadgePrioritySchema,
});
export type DesktopUnreadBadge = z.infer<typeof desktopUnreadBadgeSchema>;

/** Сколько загрузок помнит реестр оболочки (эпик #1038) — зеркало Rust
 *  `download_registry::REGISTRY_LIMIT`: новые вытесняют старейшие. */
export const DOWNLOADS_REGISTRY_LIMIT = 100;
