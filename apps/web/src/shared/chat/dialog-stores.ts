import { createStore } from 'zustand/vanilla';
import type { PollView } from '@nodus/contracts';

import { createTabScopedStore } from '../lib/tab-scoped-store.js';

/**
 * Сторы диалогов чата (#87, #1992): пересылка, открепление, отправка вложений,
 * удаление, опрос, выбор ссылки на сущность. В десктопе изолированы по вкладкам
 * (Р3: каждый `TabShellPane` монтирует свой `ChatDialogHosts`), в браузере —
 * прежний единый singleton.
 */

export interface ForwardRequest {
  sourceConversationId: string;
  messageIds: string[];
}

interface ForwardDialogState {
  request: ForwardRequest | null;
  open: (sourceConversationId: string, messageIds: string[]) => void;
  close: () => void;
}

export const useForwardDialog = createTabScopedStore<ForwardDialogState>(
  () =>
    createStore<ForwardDialogState>((set) => ({
      request: null,
      open: (sourceConversationId, messageIds) =>
        set({ request: { sourceConversationId, messageIds } }),
      close: () => set({ request: null }),
    })),
  (store) => store.getState().close(),
);

export interface UnpinRequest {
  conversationId: string;
  messageId: string;
}

interface UnpinDialogState {
  request: UnpinRequest | null;
  ask: (conversationId: string, messageId: string) => void;
  close: () => void;
}

/** Открепление — ТОЛЬКО через диалог подтверждения (вердикт 24.09). */
export const useUnpinDialog = createTabScopedStore<UnpinDialogState>(
  () =>
    createStore<UnpinDialogState>((set) => ({
      request: null,
      ask: (conversationId, messageId) => set({ request: { conversationId, messageId } }),
      close: () => set({ request: null }),
    })),
  (store) => store.getState().close(),
);

interface AttachSendDialogState {
  scope: string | null;
  caption: string;
  open: (scope: string, initialCaption?: string) => void;
  setCaption: (caption: string) => void;
  close: () => void;
}

export const useAttachSendDialog = createTabScopedStore<AttachSendDialogState>(
  () =>
    createStore<AttachSendDialogState>((set) => ({
      scope: null,
      caption: '',
      open: (scope, initialCaption = '') => set({ scope, caption: initialCaption }),
      setCaption: (caption) => set({ caption }),
      close: () => set({ scope: null, caption: '' }),
    })),
  (store) => store.getState().close(),
);

export interface DeleteRequest {
  conversationId: string;
  messageIds: string[];
  kind?: 'message' | 'poll';
}

interface DeleteDialogState {
  request: DeleteRequest | null;
  ask: (conversationId: string, messageIds: string[], kind?: 'message' | 'poll') => void;
  close: () => void;
}

export const useDeleteDialog = createTabScopedStore<DeleteDialogState>(
  () =>
    createStore<DeleteDialogState>((set) => ({
      request: null,
      ask: (conversationId, messageIds, kind) =>
        set({
          request: {
            conversationId,
            messageIds,
            ...(kind === 'poll' ? { kind: 'poll' as const } : {}),
          },
        }),
      close: () => set({ request: null }),
    })),
  (store) => store.getState().close(),
);

export interface PollDialogRequest {
  conversationId: string;
  edit?: { messageId: string; poll: PollView };
}

interface PollDialogState {
  request: PollDialogRequest | null;
  open: (conversationId: string) => void;
  openEdit: (conversationId: string, messageId: string, poll: PollView) => void;
  close: () => void;
}

export const usePollDialog = createTabScopedStore<PollDialogState>(
  () =>
    createStore<PollDialogState>((set) => ({
      request: null,
      open: (conversationId) => set({ request: { conversationId } }),
      openEdit: (conversationId, messageId, poll) =>
        set({ request: { conversationId, edit: { messageId, poll } } }),
      close: () => set({ request: null }),
    })),
  (store) => store.getState().close(),
);

export interface EntityLinkPickerRequest {
  focusId: string;
  projectId?: string;
}

interface EntityLinkPickerDialogState {
  request: EntityLinkPickerRequest | null;
  open: (focusId: string, projectId?: string) => void;
  close: () => void;
}

export const useEntityLinkPickerDialog = createTabScopedStore<EntityLinkPickerDialogState>(
  () =>
    createStore<EntityLinkPickerDialogState>((set) => ({
      request: null,
      open: (focusId, projectId) => set({ request: { focusId, projectId } }),
      close: () => set({ request: null }),
    })),
  (store) => store.getState().close(),
);
