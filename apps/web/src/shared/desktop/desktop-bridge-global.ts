/**
 * Глобальная инъекция оболочки — ядро моста (ADR-0019): сигнатура
 * `window.nodusDesktop` (инициализационный скрипт bridge.rs), геттер и
 * гвард «мы внутри оболочки». Отдельным файлом, чтобы секции моста
 * (команды окна, файлы/загрузки) импортировали ядро без циклов.
 */
import { SHELL_PANEL_HEIGHT, type DesktopUnreadBadgePriority } from '@nodus/contracts';

/** Сигнатура инъекции оболочки (инициализационный скрипт bridge.rs). */
interface NodusDesktopGlobal {
  readonly shellVersion: string;
  readonly platform: string;
  showPopup(payload: unknown): Promise<void>;
  logPopupDecision(payload: unknown): Promise<void>;
  setUnreadBadge(count: number | null, priority?: DesktopUnreadBadgePriority | null): Promise<void>;
  flashTaskbar(critical: boolean): Promise<void>;
  openExternal(url: string): Promise<void>;
  /** Путь на файловом сервере (#558, W15-01): allowlist серверов хранится в Rust
   *  из доверенного подписанного снимка / локальной политики, веб передаёт только путь. */
  openUncPath?(path: string): Promise<void>;
  revealUncPath?(path: string): Promise<void>;
  /** Синхронизация подписанной политики разрешённых файловых серверов в Rust (W15-01). */
  syncFileServersPolicy?(snapshot: unknown): Promise<void>;
  /** Полный сброс пользовательского UI оболочки при выходе/смене аккаунта (W15-10). */
  clearSessionUi?(): Promise<void>;
  /** Кнопки окна безрамочной оболочки (ADR-0055): только новые оболочки —
   *  установленная с системным заголовком команд не знает. */
  windowMinimize?(): Promise<void>;
  windowToggleMaximize?(): Promise<void>;
  windowClose?(): Promise<void>;
  windowStartDragging?(): Promise<void>;
  windowIsMaximized?(): Promise<boolean>;
  /** Активировать главное окно после внешнего жеста (напр. дроп файла с другого монитора, #1681). */
  windowFocus?(): Promise<void>;
  /** Записать текст в буфер обмена (только запись, ≤ 4096 символов). */
  copyText?(text: string): Promise<void>;
  /** Реестр загрузок (#1038, #1358, W15-09): команды списка, показа в папке,
   *  безопасного открытия файла по идентификатору записи и очистки истории. */
  downloadsList?(): Promise<unknown>;
  downloadReveal?(id: string): Promise<void>;
  downloadOpen?(id: string): Promise<void>;
  downloadsClear?(): Promise<void>;
  dismissPopups(conversationId: string, upToSeq?: number): Promise<void>;
  /** Плашка таймера (#1049): пуш состояния (null — скрыть). Только новые
   *  оболочки — установленная старая команды не знает, веб молча no-op. */
  setTimerWidgetState?(state: unknown): Promise<void>;
  /** Зона обхода попапов над видимым ChatComposer (#1502): прямоугольник в
   *  CSS-px окна + dpr, либо null. На старых оболочках отсутствует — no-op. */
  setPopupAvoidRect?(rect: unknown): Promise<void>;
  /** Управляет подавлением попапов при демонстрации/записи экрана и в полноэкранном
   *  режиме (`SHQueryUserNotificationState`, #1844). На старых оболочках отсутствует — no-op. */
  setSuppressPopupsOnBusy?(enabled: boolean): Promise<void>;
  setUiTheme(theme: 'light' | 'dark'): Promise<void>;
  /** Тема, выбранная в экране подключения оболочки (#1505); на старых оболочках отсутствует. */
  getUiTheme?(): Promise<unknown>;
  getShellInfo(): Promise<unknown>;
  getUpdateState(): Promise<unknown>;
  applyUpdate(): Promise<void>;
  shellReady(): Promise<void>;
  onEvent(type: string, fn: (payload: unknown) => void): () => void;
}

declare global {
  interface Window {
    nodusDesktop?: NodusDesktopGlobal;
    __nodusDesktopInvoke?: (type: string, payload: unknown) => boolean;
  }
}

export function getDesktopBridge(): NodusDesktopGlobal | null {
  return typeof window !== 'undefined' && window.nodusDesktop ? window.nodusDesktop : null;
}

/**
 * Плашка таймера (#1049) есть в этой оболочке: команда пуша объявлена.
 * Старая установленная оболочка команды не знает — там остаётся чип топбара,
 * иначе индикатор идущего таймера пропал бы совсем (обновление оболочки ждёт
 * решения пользователя, #263).
 */
export function hasTimerWidget(): boolean {
  return typeof getDesktopBridge()?.setTimerWidgetState === 'function';
}

/** Портал открыт внутри десктоп-оболочки (не в браузере). */
export function isDesktopShell(): boolean {
  return getDesktopBridge() !== null;
}

/**
 * Высота строки панели безрамочного окна (ADR-0055) над окном: в оболочке —
 * контракт `SHELL_PANEL_HEIGHT` (px, не масштабируется), в браузере — 0
 * (панель не монтируется). Оверлеи карточек продукта (ADR-0009) и прочие
 * «парящие листы» отступают от этой кромки с тем же зазором периметра:
 * верхняя строка окна (вкладки, ⟳, адрес) остаётся видимой и кликабельной
 * при открытой карточке (#1038, вердикт владельца 25.11).
 */
export function shellPanelHeight(): number {
  return isDesktopShell() ? SHELL_PANEL_HEIGHT : 0;
}
