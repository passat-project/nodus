import {
  DESKTOP_BRIDGE_EVENTS,
  desktopUnreadBadgeSchema,
  downloadEntrySchema,
  downloadProgressEventSchema,
  downloadStartedEventSchema,
  openConversationEventSchema,
  openLetterEventSchema,
  openProjectEventSchema,
  openTaskEventSchema,
  openUrlEventSchema,
  popupDiagnosticSchema,
  popupPayloadSchema,
  popupReplyEventSchema,
  shellFocusEventSchema,
  shellInfoSchema,
  shellUpdateStateSchema,
  shellVisibilityEventSchema,
  systemActivityEventSchema,
  type DesktopUnreadBadge,
  type OpenConversationEvent,
  type OpenLetterEvent,
  type OpenProjectEvent,
  type OpenTaskEvent,
  type OpenUrlEvent,
  type PopupReplyEvent,
  type ShellUpdateState,
} from '@nodus/contracts';
import {
  markPushOpenInteraction,
  markUserInteraction,
  setShellFocused,
  setShellVisible,
  setSystemActive,
} from '../attention/attention-store.js';
import { playNotificationSound } from '../notifications/notification-sound.js';

import {
  notifyDownloadFinished,
  notifyDownloadProgress,
  notifyDownloadStarted,
} from './desktop-bridge-files.js';
import { getDesktopBridge } from './desktop-bridge-global.js';

export {
  getDesktopBridge,
  hasTimerWidget,
  isDesktopShell,
  shellPanelHeight,
} from './desktop-bridge-global.js';
export * from './desktop-bridge-window.js';
export * from './desktop-bridge-files.js';

/**
 * Мост «портал ↔ десктоп-оболочка» (ADR-0019): веб-приложение при наличии
 * `window.nodusDesktop` (инъекция оболочки) командует дисплеем — попапы,
 * бейдж непрочитанных, мигание таскбара. Логика уведомлений (правила M8,
 * непрочитанные, фокус беседы) живёт ЗДЕСЬ, в веб-приложении; оболочка не
 * хранит токены — команды несут только данные для показа. Обратное
 * направление — события `__nodusDesktopInvoke` (eval из Rust). Секции по
 * одной ответственности — ядро (global), окно (window), файлы/загрузки
 * (files) — ре-экспортируются отсюда: поверхность импорта моста одна.
 */

/**
 * Видимость и фокус оболочки (#770, ADR-0038) живут в единой модели внимания
 * (`shared/attention/attention-store.ts`): скрытие в трей и свёрнутость
 * окна WebView2 может не отражать в `document.hidden`/`hasFocus` — события
 * оболочки корректируют модель. В браузере оба флага остаются true.
 */
export function setShellVisibleFromShell(visible: boolean): void {
  setShellVisible(visible);
}

/** Фокус главного окна оболочки (shell-focus; minimize → false). */
export function setShellFocusedFromShell(focused: boolean): void {
  setShellFocused(focused);
}

/**
 * Доставка попапа: `sent` — оболочка приняла (окно создано или в очереди),
 * `invalid` — payload не прошёл контракт (наша ошибка, не показываем),
 * `unavailable` — моста нет (браузер). Rejection моста (Rust Err) летит
 * вызывающему — это отдельный случай `rejected` в диагностике (#811).
 */
export type DesktopPopupDelivery = 'sent' | 'invalid' | 'unavailable';

/** Показать попап уведомления в оболочке (валидация контракта — на границе).
 *  Звук уведомления (#2017) проигрывается ровно после успешного принятия попапа оболочкой,
 *  если не передан флаг `silentSound: true` (режим «Без звука» конкретного чата, #2021). */
export async function desktopShowPopup(
  payload: unknown,
  options?: { silentSound?: boolean },
): Promise<DesktopPopupDelivery> {
  const bridge = getDesktopBridge();
  if (!bridge) return 'unavailable';
  const parsed = popupPayloadSchema.safeParse(payload);
  if (!parsed.success) return 'invalid';
  await bridge.showPopup(parsed.data);
  if (!options?.silentSound || parsed.data.urgent) {
    void playNotificationSound({
      urgent: parsed.data.urgent,
      dedupKey: `popup:${parsed.data.id}`,
    });
  }
  return 'sent';
}

/**
 * Записать решение гейта попапа в лог оболочки (#811): панель `?wsdebug=1`
 * живёт в браузере, а попапы — в оболочке, где URL не принимает query.
 * Best-effort: только id/коды, без текста; ошибка моста не влияет на попапы.
 */
export function desktopLogPopupDecision(payload: unknown): void {
  const bridge = getDesktopBridge();
  if (!bridge) return;
  // Установленная оболочка до 1.0.19 команду не знает: веб обновляется
  // раньше оболочки — вызов undefined уронил бы показ попапа. Диагностика
  // best-effort, старый мост молча пропускаем.
  const log = bridge.logPopupDecision;
  if (typeof log !== 'function') return;
  const parsed = popupDiagnosticSchema.safeParse(payload);
  if (!parsed.success) return;
  try {
    void log.call(bridge, parsed.data).catch(() => undefined);
  } catch {
    // закрытый/старый мост — диагностика не критична
  }
}

/** Кэш экземпляров старой оболочки, не поддерживающих серый уровень `normal` (#2081). */
const normalBadgeUnsupportedBridges = new WeakSet<object>();
/** Монотонный счётчик вызовов `desktopSetUnreadBadge`: защита от затирания свежего бейджа
 *  устаревшим асинхронным fallback-сбросом при гонке IPC (#2081). */
let unreadBadgeSeq = 0;

/** Проверяет, отклонила ли старая десктоп-оболочка приоритет `'normal'` ошибкой `invalid_priority`. */
function isInvalidBadgePriorityError(error: unknown): boolean {
  if (typeof error === 'string') return error.includes('invalid_priority');
  if (error instanceof Error) return error.message.includes('invalid_priority');
  return false;
}

/**
 * Бейдж непрочитанных на панели задач Windows и в системном трее (#1425, #2081):
 * принимает `{ count, priority: 'urgent' | 'important' | 'normal' }`, число (обратная
 * совместимость → `'important'`) или `null` (снять бейдж). Передаёт `(count, priority)`
 * двумя аргументами, чтобы старая оболочка с сигнатурой `(count)` не падала; если
 * установленная старая оболочка отклоняет `'normal'` (`invalid_priority`), безопасно
 * снимает бейдж через `(null, null)` только при актуальном `seq`, чтобы не затереть
 * более свежий вызов `important`/`urgent`.
 */
export async function desktopSetUnreadBadge(
  badge: DesktopUnreadBadge | number | null,
): Promise<void> {
  const bridge = getDesktopBridge();
  if (!bridge) return;
  const seq = ++unreadBadgeSeq;
  if (badge === null) {
    await bridge.setUnreadBadge(null, null);
    return;
  }
  const normalized = typeof badge === 'number' ? { count: badge, priority: 'important' } : badge;
  if (typeof normalized.count === 'number' && normalized.count <= 0) {
    await bridge.setUnreadBadge(null, null);
    return;
  }
  const parsed = desktopUnreadBadgeSchema.safeParse(normalized);
  if (!parsed.success) return;
  if (parsed.data.priority === 'normal' && normalBadgeUnsupportedBridges.has(bridge)) {
    await bridge.setUnreadBadge(null, null);
    return;
  }
  try {
    await bridge.setUnreadBadge(parsed.data.count, parsed.data.priority);
  } catch (error) {
    if (parsed.data.priority === 'normal' && isInvalidBadgePriorityError(error)) {
      normalBadgeUnsupportedBridges.add(bridge);
      if (seq === unreadBadgeSeq) {
        await bridge.setUnreadBadge(null, null);
      }
      return;
    }
    throw error;
  }
}

/** Мигание значка на панели задач (важное — критичный режим до фокуса). */
export async function desktopFlashTaskbar(critical: boolean): Promise<void> {
  const bridge = getDesktopBridge();
  if (!bridge) return;
  await bridge.flashTaskbar(critical);
}

/** Внешняя ссылка — в системный браузер (гвард навигации оболочки). */
export async function desktopOpenExternal(url: string): Promise<void> {
  const bridge = getDesktopBridge();
  if (!bridge) return;
  await bridge.openExternal(url);
}

/**
 * Погасить попапы беседы: хост чата зовёт при открытии беседы (модель
 * Telegram unlinkHistory — открыл чат, его уведомления больше не висят).
 * #771: с `upToSeq` — прочтение на другом устройстве: оболочка гасит только
 * попапы сообщений до watermark, более новое непрочитанное остаётся.
 */
export async function desktopDismissPopups(
  conversationId: string,
  upToSeq?: number,
): Promise<void> {
  const bridge = getDesktopBridge();
  if (!bridge) return;
  if (upToSeq === undefined) await bridge.dismissPopups(conversationId);
  else await bridge.dismissPopups(conversationId, upToSeq);
}

/**
 * Передаёт оболочке настройку скрытия всплывающих карточек при демонстрации,
 * записи экрана и полноэкранных окнах (#1844). На старых версиях оболочки без
 * этой команды молча завершается без ошибки.
 */
export async function desktopSetSuppressPopupsOnBusy(enabled: boolean): Promise<void> {
  const bridge = getDesktopBridge();
  if (!bridge || typeof bridge.setSuppressPopupsOnBusy !== 'function') return;
  await bridge.setSuppressPopupsOnBusy(enabled);
}

/**
 * Тема приложения для попапов оболочки: попап-мини-UI не знает выбора
 * пользователя — шлём при старте и каждой смене (фидбек владельца 08.10:
 * «тема попапов зависит от темы приложения, не Windows»).
 */
export async function desktopSetUiTheme(theme: 'light' | 'dark'): Promise<void> {
  const bridge = getDesktopBridge();
  if (!bridge) return;
  await bridge.setUiTheme(theme);
}

/**
 * Прочитать тему, выбранную пользователем в оболочке до перехода на портал
 * (#1505): возвращает `'light' | 'dark'`, либо `null`, если тема не задавалась
 * или старая оболочка не знает команды `getUiTheme`.
 */
export async function desktopGetUiTheme(): Promise<'light' | 'dark' | null> {
  const bridge = getDesktopBridge();
  if (!bridge || typeof bridge.getUiTheme !== 'function') return null;
  try {
    const raw = await bridge.getUiTheme();
    return raw === 'dark' || raw === 'light' ? raw : null;
  } catch {
    return null;
  }
}

/** Диагностика: версия и платформа оболочки. */
export async function getShellInfo(): Promise<{ version: string; platform: string } | null> {
  const bridge = getDesktopBridge();
  if (!bridge) return null;
  const parsed = shellInfoSchema.safeParse(await bridge.getShellInfo());
  return parsed.success ? parsed.data : null;
}

/**
 * Состояние автообновления оболочки (пассивный поток #263): null вне оболочки.
 */
export async function getShellUpdateState(): Promise<ShellUpdateState | null> {
  const bridge = getDesktopBridge();
  if (!bridge) return null;
  const parsed = shellUpdateStateSchema.safeParse(await bridge.getUpdateState());
  return parsed.success ? parsed.data : null;
}

/**
 * Применить скачанное обновление: passive-установка и перезапуск оболочки
 * (процесс завершает установщик, он же возвращает приложение). Ложь — обновле-
 * ния нет или мост недоступен.
 */
export async function desktopApplyUpdate(): Promise<boolean> {
  const bridge = getDesktopBridge();
  if (!bridge) return false;
  try {
    await bridge.applyUpdate();
    return true;
  } catch {
    return false;
  }
}

/**
 * Подписка на события оболочки с zod-фильтром по контракту: слушатель зовётся
 * только для валидного payload'а (кривой формат = шум за границей приложения).
 */
export function onDesktopEvent<T>(
  type: (typeof DESKTOP_BRIDGE_EVENTS)[keyof typeof DESKTOP_BRIDGE_EVENTS],
  schema: { safeParse(input: unknown): { success: true; data: T } | { success: false } },
  fn: (payload: T) => void,
): () => void {
  const bridge = getDesktopBridge();
  // Обёртка обязательна: старая оболочка/стаб без onEvent (или чей onEvent
  // вернул не-функцию) не должен ронять cleanup эффектов — «unsubscribe is
  // not a function» сносил каркас целиком (#1038).
  const off = bridge?.onEvent?.(type, (raw) => {
    const parsed = schema.safeParse(raw);
    if (parsed.success) fn(parsed.data);
  });
  return typeof off === 'function' ? off : () => undefined;
}

/**
 * Регистрация слушателей моста «оболочка → веб» и сигнал готовности:
 * оболочка доставляет отложенный deep link только после shellReady.
 * Вызывается хостом (app-shell) после монтирования всех слушателей.
 */
export function bindDesktopShellEvents(handlers: {
  onPopupReply: (payload: PopupReplyEvent) => void;
  onOpenConversation: (payload: OpenConversationEvent) => void;
  onOpenLetter: (payload: OpenLetterEvent) => void;
  onOpenTask?: (payload: OpenTaskEvent) => void;
  onOpenProject?: (payload: OpenProjectEvent) => void;
  /** Адрес портала из глубокого входа `nodus://open?url=…` (#1126). */
  onOpenUrl: (payload: OpenUrlEvent) => void;
}): () => void {
  const unsubs = [
    onDesktopEvent(DESKTOP_BRIDGE_EVENTS.popupReply, popupReplyEventSchema, handlers.onPopupReply),
    onDesktopEvent(
      DESKTOP_BRIDGE_EVENTS.openConversation,
      openConversationEventSchema,
      (payload) => {
        markPushOpenInteraction({
          conversationId: payload.conversationId,
          threadRootId: payload.threadRootId ?? null,
        });
        handlers.onOpenConversation(payload);
      },
    ),
    // Клик по попапу «Поступило письмо» (#618) — карточка письма.
    onDesktopEvent(DESKTOP_BRIDGE_EVENTS.openLetter, openLetterEventSchema, (payload) => {
      markUserInteraction({ wakeShell: true });
      handlers.onOpenLetter(payload);
    }),
    // Клик по попапу задачи или проекта (#1416) — карточка сущности.
    ...(handlers.onOpenTask
      ? [
          onDesktopEvent(DESKTOP_BRIDGE_EVENTS.openTask, openTaskEventSchema, (payload) => {
            markUserInteraction({ wakeShell: true });
            handlers.onOpenTask?.(payload);
          }),
        ]
      : []),
    ...(handlers.onOpenProject
      ? [
          onDesktopEvent(DESKTOP_BRIDGE_EVENTS.openProject, openProjectEventSchema, (payload) => {
            markUserInteraction({ wakeShell: true });
            handlers.onOpenProject?.(payload);
          }),
        ]
      : []),
    // Ссылка на портал из другой программы (#1126): адрес уже свернут
    // оболочкой с origin портала и пришел маршрутом — ведёт роутер.
    onDesktopEvent(DESKTOP_BRIDGE_EVENTS.openUrl, openUrlEventSchema, (payload) => {
      markUserInteraction();
      handlers.onOpenUrl(payload);
    }),
    // Скрытие в трей: WebView2 может не трогать document.hidden — сигнал
    // оболочки переключает портал в «фон» для гейтов уведомлений.
    onDesktopEvent(DESKTOP_BRIDGE_EVENTS.shellVisibility, shellVisibilityEventSchema, (payload) =>
      setShellVisible(payload.visible),
    ),
    // Фокус/свёрнутость главного окна (#770): свёрнутое окно WebView2 может
    // оставаться «видимым» и сохранять hasFocus — внимание корректирует
    // оболочка (WindowEvent::Focused + Resized/is_minimized).
    onDesktopEvent(DESKTOP_BRIDGE_EVENTS.shellFocus, shellFocusEventSchema, (payload) =>
      setShellFocused(payload.focused),
    ),
    // Системная активность всего ПК и блокировка экрана (#1316, #1516):
    // `active` управляет статусом присутствия и запрещает чтение в простое,
    // `locked` (Win+L / отключение RDP) дополнительно гасит внимание окна.
    onDesktopEvent(DESKTOP_BRIDGE_EVENTS.systemActivity, systemActivityEventSchema, (payload) =>
      setSystemActive(payload.active, payload.locked ?? false),
    ),
    // Старт, прогресс и завершение загрузки (#1038, #1358): валидные события
    // уходят всем подписчикам единой панели «Загрузки» без отдельного Tauri-окна.
    onDesktopEvent(DESKTOP_BRIDGE_EVENTS.downloadStarted, downloadStartedEventSchema, (event) => {
      notifyDownloadStarted(event);
    }),
    onDesktopEvent(DESKTOP_BRIDGE_EVENTS.downloadProgress, downloadProgressEventSchema, (event) => {
      notifyDownloadProgress(event);
    }),
    onDesktopEvent(DESKTOP_BRIDGE_EVENTS.downloadFinished, downloadEntrySchema, (entry) => {
      notifyDownloadFinished(entry);
    }),
  ];
  // Оболочка доставляет отложенный deep link только после этого сигнала.
  void getDesktopBridge()?.shellReady();
  return () => {
    unsubs.forEach((u) => u());
    setSystemActive(null);
  };
}
