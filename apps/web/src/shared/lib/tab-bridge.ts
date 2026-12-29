/**
 * Мост к вкладкам браузерного типа (#1038 фаза C, #1992, порт-адаптер — зеркало
 * `card-bridge.ts`): shared-слой и фичи взаимодействуют с вкладками, НЕ импортируя
 * `features/portal-tabs` (направление слоёв `app → features → shared`, I6).
 * Реализацию регистрирует `DesktopTabsRuntime` при старте оболочки; до регистрации
 * (браузер без панели вкладок и unit-тесты) вызовы — безопасный no-op.
 */

/** Полезная нагрузка открытия чата из десктоп-пуша, deep-link или сбоя быстрого ответа (В2 #1992). */
export interface PushConversationPayload {
  conversationId: string;
  /** Полный адрес беседы с типом и `?thread=`, собранный вызывающим через `cachedConversation`. */
  url: string;
  threadRootId?: string | null;
  messageId?: string | null;
}

export interface TabBridgePort {
  /**
   * Открыть новую вкладку по явному действию пользователя (`+`, средний клик,
   * `Ctrl/Cmd/Shift+ЛКМ`, ПКМ). `focus: false` — создать в спящем фоне до клика (#1992).
   */
  openInNewTab(url: string, options?: { focus?: boolean; title?: string }): void;
  /**
   * Открыть документ `/files/<id>` в отдельной вкладке или сфокусировать уже
   * открытую вкладку этого файла без создания дубля (#2012). `focus: false` —
   * открыть в фоне (или оставить существующую вкладку на месте без увода фокуса).
   */
  openOrFocusFileTab(url: string, options?: { focus?: boolean; title?: string }): void;
  /**
   * Открыть беседу по клику на десктоп-пуш / `nodus://chat/<id>` (В2 #1992):
   * никогда не создаёт новую вкладку — фокусирует существующую вкладку этого чата
   * либо открывает слайдер `messenger:<id>` поверх текущей активной вкладки.
   */
  openConversationFromPush(payload: PushConversationPayload): void;
  /**
   * Открыть внешнюю ссылку на портал `nodus://open?url=…` (В3 #1992):
   * открывает цель в текущей активной вкладке, не плодя лишних вкладок.
   */
  openExternalPortalUrl(url: string): void;
  /** Сессионный заголовок КОНКРЕТНОЙ вкладки `tabId` (`undefined` — вернуть метку модуля). */
  setTabTitle(tabId: string, title: string | undefined): void;
  /** Запросить закрытие вкладки (с проверкой `isTabDirty(tabId)` и диалогом подтверждения). */
  requestCloseTab(tabId: string): void;
  /** Запросить перезагрузку активной вкладки (`⟳` без обновления сборки портала). */
  requestReloadActiveTab(): void;
}

let port: TabBridgePort | null = null;

export function registerTabBridge(impl: TabBridgePort): () => void {
  port = impl;
  return () => {
    if (port === impl) port = null;
  };
}

export function openInNewTab(url: string, options?: { focus?: boolean; title?: string }): void {
  port?.openInNewTab(url, options);
}

/** Открыть документ `/files/<id>` в отдельной вкладке десктопа или сфокусировать существующую (#2012). */
export function openOrFocusFileTab(
  url: string,
  options?: { focus?: boolean; title?: string },
): void {
  port?.openOrFocusFileTab(url, options);
}

export function openConversationFromPush(payload: PushConversationPayload): void {
  port?.openConversationFromPush(payload);
}

export function openExternalPortalUrl(url: string): void {
  port?.openExternalPortalUrl(url);
}

export function setPortalTabTitle(tabId: string, title: string | undefined): void {
  port?.setTabTitle(tabId, title);
}

export function requestClosePortalTab(tabId: string): void {
  port?.requestCloseTab(tabId);
}

export function requestReloadActivePortalTab(): void {
  port?.requestReloadActiveTab();
}
