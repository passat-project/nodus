import { invoke } from '@tauri-apps/api/core';

import type { PopupPayload, ShellInfo, ShellUpdateState } from '@nodus/contracts';

/**
 * Типизированные обёртки IPC мини-UI оболочки (локальный origin — команды
 * разрешены статической capability `shell-ui`). Схемы зеркалят Rust:
 * apps/desktop/src-tauri/src/{portal,bridge,popups}.rs — рассинхрон = баг.
 */

/** Состояние подключения к порталу (драйвер экрана «Адрес портала»). */
export type ConnectionState =
  | {
      status: 'idle';
      savedAddress?: string | null;
      defaultAddress?: string | null;
      lastAddress?: string | null;
    }
  | { status: 'connecting' }
  | { status: 'offline'; address: string }
  | { status: 'needs-update'; address: string; serverName: string; minShellVersion: string }
  | { status: 'ready'; address: string; serverName: string };

export type UpdateOutcome =
  { status: 'up-to-date' } | { status: 'installing' } | { status: 'unavailable' };

export const shellApi = {
  getState: () => invoke<ConnectionState>('get_connection_state'),

  /** Валидирует адрес, сохраняет и пробует подключиться (fetch config). */
  connect: (address: string) => invoke<ConnectionState>('submit_portal_address', { address }),

  /** Повторить подключение к сохранённому адресу (офлайн-заглушка). */
  retry: () => invoke<ConnectionState>('retry_connection'),

  /** Запустить проверку и тихую установку обновления оболочки. */
  runUpdater: () => invoke<UpdateOutcome>('run_updater'),

  /** Смена сервера: на экране офлайна/обновления возвращает `idle` на месте, при открытом портале перезапускает оболочку (#1503). */
  changeServer: () => invoke<ConnectionState>('change_server'),

  /** Версия и платформа оболочки (меню «Приложение» панели). */
  getShellInfo: () => invoke<ShellInfo>('get_shell_info'),

  /** Состояние автообновления (меню «Приложение» панели). */
  getUpdateState: () => invoke<ShellUpdateState>('get_update_state'),

  /** Кнопки окна безрамочной оболочки (ADR-0055): команды моста. */
  windowMinimize: () => invoke<void>('window_minimize'),
  windowToggleMaximize: () => invoke<void>('window_toggle_maximize'),
  windowClose: () => invoke<void>('window_close'),
  /** Перетаскивание за пустое место панели (mousedown левой кнопкой, detail === 1). */
  windowStartDragging: () => invoke<void>('window_start_dragging'),
  windowIsMaximized: () => invoke<boolean>('window_is_maximized'),

  /** Синхронизация светлой/тёмной темы между экраном подключения, попапами и порталом (#1505). */
  setUiTheme: (theme: 'light' | 'dark') => invoke<void>('set_ui_theme', { theme }),
  getUiTheme: () => invoke<'light' | 'dark' | null>('get_ui_theme'),
};

/** Данные попапа (pull из Rust после загрузки окна; автозакрытия нет —
 *  угасанием командует Rust-тикер по активности пользователя). Тема —
 *  прикладывается Rust-ом к payload (#305): мини-UI применяет её до рендера,
 *  в контракт web→shell она не входит. `fadeMs` — та же длительность таяния,
 *  что у Rust-таймера закрытия (#998): CSS не держит вторую константу.
 *  `count` — число схлопнутых сообщений в этом попапе (#1460; >1 → бейдж `+N`). */
export type PopupData = PopupPayload & {
  theme?: 'light' | 'dark';
  fadeMs?: number;
  count?: number;
};
