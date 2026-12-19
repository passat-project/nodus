import { lazy, Suspense, useEffect, useRef } from 'react';

import { focusComposerWhenFree, focusConversationComposerWhenFree } from './composer-focus.js';
import { ChatMediaLightboxHost } from './chat-media-lightbox-host.js';
import { DeleteDialogHost } from './delete-dialog.js';
import {
  useAttachSendDialog,
  useDeleteDialog,
  useEntityLinkPickerDialog,
  useForwardDialog,
  usePollDialog,
  useUnpinDialog,
} from './dialog-stores.js';
import { EntityLinkPickerDialogHost } from './entity-link-picker-dialog.js';
import { ForwardDialogHost } from './forward-dialog.js';
import { PollCreateDialogHost } from './poll-create-dialog.js';
import { SelectionQuoteBubble } from './selection-quote-bubble.js';
import { UnpinDialogHost } from './unpin-dialog.js';

/** Ленивое окно отправки вложений: не грузится в стартовый чанк до прикрепления файла. */
const LazyAttachSendDialogHost = lazy(() =>
  import('./attach-send-dialog.js').then((m) => ({ default: m.AttachSendDialogHost })),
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
  const attachScope = useAttachSendDialog((s) => s.scope);
  return (
    <>
      <ForwardDialogHost />
      <DeleteDialogHost />
      <UnpinDialogHost />
      {attachScope ? (
        <Suspense fallback={null}>
          <LazyAttachSendDialogHost />
        </Suspense>
      ) : null}
      <PollCreateDialogHost />
      <EntityLinkPickerDialogHost />
      <ChatMediaLightboxHost />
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
