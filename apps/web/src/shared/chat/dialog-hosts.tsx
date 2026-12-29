import { lazy, Suspense, useEffect, useRef } from 'react';

import { focusComposerWhenFree, focusConversationComposerWhenFree } from './composer-focus.js';
import { DeleteDialogHost } from './delete-dialog.js';
import {
  useAttachSendDialog,
  useDeleteDialog,
  useEntityLinkPickerDialog,
  useForwardDialog,
  usePollDialog,
  useUnpinDialog,
} from './dialog-stores.js';
import { useMediaLightboxStore } from './media-lightbox-store.js';
import { SelectionQuoteBubble } from './selection-quote-bubble.js';
import { UnpinDialogHost } from './unpin-dialog.js';

/** Ленивые окна чата: не грузятся в стартовый чанк до первого открытия пользователем. */
const LazyAttachSendDialogHost = lazy(() =>
  import('./attach-send-dialog.js').then((m) => ({ default: m.AttachSendDialogHost })),
);
const LazyChatMediaLightboxHost = lazy(() =>
  import('./chat-media-lightbox-host.js').then((m) => ({ default: m.ChatMediaLightboxHost })),
);
const LazyForwardDialogHost = lazy(() =>
  import('./forward-dialog.js').then((m) => ({ default: m.ForwardDialogHost })),
);
const LazyPollCreateDialogHost = lazy(() =>
  import('./poll-create-dialog.js').then((m) => ({ default: m.PollCreateDialogHost })),
);
const LazyEntityLinkPickerDialogHost = lazy(() =>
  import('./entity-link-picker-dialog.js').then((m) => ({
    default: m.EntityLinkPickerDialogHost,
  })),
);

/**
 * Единая точка монтирования глобальных диалогов чата (#87): пересылка и
 * подтверждение удаления живут в app-shell рядом с Toaster — инициаторы
 * (контекстное меню сообщения, полоса селекта в любом хосте) кладут запрос
 * в dialog-stores, диалог один на приложение (портал, z-порядок — канон
 * оверлеев z-[70]). Баббл-цитата выделения — тоже один на приложение
 * (слушает document, портал в body поверх оверлеев).
 */
export function ChatDialogHosts() {
  useComposerRestoreAfterDialogs();
  const forwardOpen = useForwardDialog((s) => s.request !== null);
  const attachScope = useAttachSendDialog((s) => s.scope);
  const pollOpen = usePollDialog((s) => s.request !== null);
  const entityLinkOpen = useEntityLinkPickerDialog((s) => s.request !== null);
  const lightboxOpen = useMediaLightboxStore((s) => s.request !== null);
  return (
    <>
      {forwardOpen ? (
        <Suspense fallback={null}>
          <LazyForwardDialogHost />
        </Suspense>
      ) : null}
      <DeleteDialogHost />
      <UnpinDialogHost />
      {attachScope ? (
        <Suspense fallback={null}>
          <LazyAttachSendDialogHost />
        </Suspense>
      ) : null}
      {pollOpen ? (
        <Suspense fallback={null}>
          <LazyPollCreateDialogHost />
        </Suspense>
      ) : null}
      {entityLinkOpen ? (
        <Suspense fallback={null}>
          <LazyEntityLinkPickerDialogHost />
        </Suspense>
      ) : null}
      {lightboxOpen ? (
        <Suspense fallback={null}>
          <LazyChatMediaLightboxHost />
        </Suspense>
      ) : null}
      <SelectionQuoteBubble />
    </>
  );
}

/** «Вечный курсор» после глобальных диалогов (баг #91): пересылка/удаление/
 *  откреп гасили мигающий курсор композера — Radix возвращает фокус триггеру
 *  контекстного меню, которого к моменту закрытия уже нет в DOM. Закрытие
 *  любого из трёх диалогов возвращает курсор в композер беседы-источника,
 *  дождавшись освобождения оверлей-слоёв (канон #71: не красть фокус у
 *  открытого слоя — следующий диалог поверх переживёт переход безболезненно). */
function useComposerRestoreAfterDialogs() {
  const forward = useForwardDialog((s) => s.request);
  const remove = useDeleteDialog((s) => s.request);
  const unpin = useUnpinDialog((s) => s.request);
  const attachScope = useAttachSendDialog((s) => s.scope);
  const entityLinkPicker = useEntityLinkPickerDialog((s) => s.request);
  const poll = usePollDialog((s) => s.request);
  const lastSource = useRef<string | null>(null);
  const lastAttach = useRef<string | null>(null);
  const focusScope = attachScope ?? entityLinkPicker?.focusId ?? null;
  const source =
    forward?.sourceConversationId ??
    remove?.conversationId ??
    unpin?.conversationId ??
    poll?.conversationId ??
    null;
  useEffect(() => {
    if (focusScope) {
      lastAttach.current = focusScope;
      return;
    }
    if (lastAttach.current) {
      // Окна вложений и выбора ссылки знают точный focusId композера (вкл. thread:<id> и lazy-node:<id>).
      focusComposerWhenFree(lastAttach.current);
      lastAttach.current = null;
      return;
    }
    if (source) {
      lastSource.current = source;
      return;
    }
    if (lastSource.current) {
      focusConversationComposerWhenFree(lastSource.current);
      lastSource.current = null;
    }
  }, [source, focusScope]);
}
