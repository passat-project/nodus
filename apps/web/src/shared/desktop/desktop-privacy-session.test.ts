// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useAuthStore } from '../auth-store.js';
import { resetAttentionForTests } from '../attention/attention-store.js';
import { resetSessionState } from '../session-reset.js';
import {
  desktopClearSessionUi,
  desktopSyncFileServersPolicy,
  setShellVisibleFromShell,
} from './desktop-bridge.js';
import { notifyDesktopMessage } from './desktop-notify.js';
import {
  installBridge,
  ME,
  messagePayload,
  queryClientWith,
} from './desktop-notify.test-helpers.js';
import { resetPopupDecisionsForTests } from './popup-diagnostics.js';
import { rememberPopupTarget, takePopupTarget } from './popup-targets.js';

/**
 * Тесты приватности десктоп-попапов, синхронизации политики серверов и сброса UI при выходе
 * (W15-01, W15-10, W15-12, W15-13).
 */
describe('приватность и изоляция сессии десктоп-моста', () => {
  beforeEach(() => {
    installBridge();
    resetPopupDecisionsForTests();
    resetAttentionForTests();
    useAuthStore.setState({ user: { id: ME, displayName: 'Я', avatarUrl: null } } as never);
  });

  afterEach(() => {
    delete window.nodusDesktop;
    resetAttentionForTests();
    useAuthStore.setState({ user: null } as never);
  });

  it('анонимная сессия (meId === null) не показывает попап (W15-13)', () => {
    setShellVisibleFromShell(false);
    useAuthStore.setState({ user: null } as never);
    notifyDesktopMessage(messagePayload(), queryClientWith({}));
    expect(window.nodusDesktop?.showPopup).not.toHaveBeenCalled();
  });

  it('при masked: true обезличивает попап чата, скрывает аватар и отключает canReply (W15-12)', () => {
    setShellVisibleFromShell(false);
    notifyDesktopMessage(messagePayload({ masked: true }), queryClientWith({}));
    expect(window.nodusDesktop?.showPopup).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'Nodus',
        preview: 'Новое уведомление — откройте Nodus',
        canReply: false,
      }),
    );
    const call = (window.nodusDesktop?.showPopup as ReturnType<typeof vi.fn>).mock
      .calls[0]![0] as Record<string, unknown>;
    expect(call.avatarUrl).toBeUndefined();
  });

  it('синхронизация подписанного снимка файловых серверов и сброс UI при resetSessionState (W15-01, W15-10)', async () => {
    const syncFileServersPolicy = vi.fn(async () => undefined);
    const clearSessionUi = vi.fn(async () => undefined);
    Object.assign(window.nodusDesktop as object, { syncFileServersPolicy, clearSessionUi });

    const snapshot = {
      payload: 'eyJ2IjoxLCJzZXJ2ZXJzIjpbIlxcXFxGUzAxXFxQcm9qZWN0cyJdLCJpYXQiOjEwMCwiZXhwIjoyMDB9',
      signature:
        'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA==',
    };
    expect(await desktopSyncFileServersPolicy(snapshot)).toBe(true);
    expect(syncFileServersPolicy).toHaveBeenCalledWith(snapshot);

    rememberPopupTarget('p-1', {
      conversationId: '11111111-1111-4111-8111-111111111111',
      threadRootId: null,
      messageId: null,
      seq: 1,
    });
    resetSessionState(ME);
    expect(clearSessionUi).toHaveBeenCalledTimes(1);
    expect(takePopupTarget('p-1')).toBeUndefined();
    expect(await desktopClearSessionUi()).toBe(true);
  });
});
