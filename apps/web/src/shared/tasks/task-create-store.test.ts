import { describe, expect, it } from 'vitest';

import {
  useAttachSendDialog,
  useDeleteDialog,
  useEntityLinkPickerDialog,
  useForwardDialog,
  usePollDialog,
  useUnpinDialog,
} from '../chat/dialog-stores.js';
import { useMediaLightboxStore } from '../chat/media-lightbox-store.js';
import { resetSessionState } from '../session-reset.js';
import { closeTaskCreate, openTaskCreate, useTaskCreateStore } from './task-create-store.js';

describe('глобальные модальные сторы — сброс при смене сессии (#1915)', () => {
  it('закрывает «Новую задачу», диалоги чата и медиа-галерею при resetSessionState()', () => {
    openTaskCreate({ projectId: 'proj-1', title: 'Черновик' });
    useForwardDialog.getState().open('conv-1', ['msg-1']);
    useUnpinDialog.getState().ask('conv-1', 'msg-2');
    useAttachSendDialog.getState().open('conv-1', 'Секретная подпись');
    useDeleteDialog.getState().ask('conv-1', ['msg-3'], 'poll');
    usePollDialog.getState().open('conv-1');
    useEntityLinkPickerDialog.getState().open('composer-1', 'proj-1');
    useMediaLightboxStore.getState().open({
      initialAttachmentId: 'att-1',
      initialItems: [],
      context: { mode: 'conversation', conversationId: 'conv-1', scope: 'all' },
    });

    resetSessionState('user-1');

    expect(useTaskCreateStore.getState().prefill).toBeNull();
    expect(useForwardDialog.getState().request).toBeNull();
    expect(useUnpinDialog.getState().request).toBeNull();
    expect(useAttachSendDialog.getState().scope).toBeNull();
    expect(useAttachSendDialog.getState().caption).toBe('');
    expect(useDeleteDialog.getState().request).toBeNull();
    expect(usePollDialog.getState().request).toBeNull();
    expect(useEntityLinkPickerDialog.getState().request).toBeNull();
    expect(useMediaLightboxStore.getState().request).toBeNull();
  });

  it('остаётся корректным при повторном закрытии и открытии «Новой задачи» после сброса', () => {
    closeTaskCreate();
    resetSessionState();
    expect(useTaskCreateStore.getState().prefill).toBeNull();

    openTaskCreate({ parentId: 'task-1' });
    expect(useTaskCreateStore.getState().prefill).toEqual({ parentId: 'task-1' });
    closeTaskCreate();
  });
});
