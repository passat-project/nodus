// @vitest-environment jsdom
import { QueryClient } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_NOTIFICATION_CATEGORIES } from '@nodus/contracts';

const apiMock = vi.hoisted(() => vi.fn());
vi.mock('../api-client.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api-client.js')>();
  return { ...actual, api: apiMock };
});

import { ApiError } from '../api-client.js';
import { chatKeys } from '../chat/chat-keys.js';
import { fetchConversationForPopup } from './desktop-notify-gates.js';

import { useAuthStore } from '../auth-store.js';
import { resetAttentionForTests } from '../attention/attention-store.js';
import { registerModalLayer, resetModalLayersForTests } from '../attention/modal-layers.js';
import {
  acquireOpenConversation,
  resetOpenConversationRegistry,
} from '../chat/open-conversation.js';
import { acquireOpenThread, resetOpenThreadRegistry } from '../chat/open-thread.js';
import {
  resetNotificationDeliveryPrefs,
  syncNotificationDeliveryPrefs,
} from '../notifications/notification-delivery-prefs.js';
import { notifyDesktopMessage } from './desktop-notify.js';
import {
  CONV,
  flush,
  installBridge,
  ME,
  messagePayload,
  queryClientWith,
} from './desktop-notify.test-helpers.js';
import { getPopupDecisions, resetPopupDecisionsForTests } from './popup-diagnostics.js';

/**
 * #809: чат под модальным слоем (просмотрщик/окно) не считается «открытым» —
 * попап приходит. #811: каждое решение гейта и исход доставки оставляют
 * строку в журнале, чтобы редкий «попап не пришёл» можно было разобрать.
 */

beforeEach(() => {
  installBridge();
  resetOpenConversationRegistry();
  resetOpenThreadRegistry();
  resetModalLayersForTests();
  resetPopupDecisionsForTests();
  resetAttentionForTests();
  resetNotificationDeliveryPrefs();
  syncNotificationDeliveryPrefs({
    dndEnabled: false,
    dndStart: '22:00',
    dndEnd: '08:00',
    pauseUntil: null,
  });
  useAuthStore.setState({ user: { id: ME, displayName: 'Я', avatarUrl: null } } as never);
});

describe('notifyDesktopMessage: модальный слой и диагностика (#809/#811)', () => {
  it('беседа открыта, но накрыта модальным слоем — попап приходит (#809)', () => {
    acquireOpenConversation(CONV);
    const releaseLayer = registerModalLayer(document.createElement('div'));
    notifyDesktopMessage(messagePayload(), queryClientWith({}));
    expect(window.nodusDesktop?.showPopup).toHaveBeenCalled();
    // Диагностика фиксирует причину пропуска гейта: overlay — и в вебе, и в
    // логе оболочки (#811: в оболочке URL не принимает ?wsdebug=1).
    expect(getPopupDecisions()).toContainEqual(
      expect.objectContaining({ reason: 'not_active', detail: 'overlay' }),
    );
    expect(window.nodusDesktop?.logPopupDecision).toHaveBeenCalledWith(
      expect.objectContaining({ reason: 'not_active', detail: 'overlay' }),
    );
    releaseLayer();
  });

  it('смотрю в беседу — попап молчит, решение гейта в журнале (#811)', () => {
    acquireOpenConversation(CONV);
    notifyDesktopMessage(messagePayload(), queryClientWith({}));
    expect(window.nodusDesktop?.showPopup).not.toHaveBeenCalled();
    expect(getPopupDecisions()).toContainEqual(expect.objectContaining({ reason: 'looking' }));
    expect(window.nodusDesktop?.logPopupDecision).toHaveBeenCalledWith(
      expect.objectContaining({ reason: 'looking' }),
    );
  });

  it('успешный попап — sent; Tauri реджектит строкой — код причины в rejected (#811)', async () => {
    notifyDesktopMessage(messagePayload(), queryClientWith({}));
    await flush();
    expect(getPopupDecisions()).toContainEqual(expect.objectContaining({ reason: 'sent' }));

    resetPopupDecisionsForTests();
    // Реальная форма отказа моста: `Err("invalid_payload")` приходит строкой
    // (tauri invoke → сериализованное Err), а не Error.
    vi.mocked(window.nodusDesktop!.showPopup).mockRejectedValueOnce('title_empty');
    notifyDesktopMessage(messagePayload(), queryClientWith({}));
    await flush();
    expect(getPopupDecisions()).toContainEqual(
      expect.objectContaining({ reason: 'rejected', detail: 'title_empty' }),
    );

    resetPopupDecisionsForTests();
    vi.mocked(window.nodusDesktop!.showPopup).mockRejectedValueOnce(new Error('ipc_failed'));
    notifyDesktopMessage(messagePayload(), queryClientWith({}));
    await flush();
    expect(getPopupDecisions()).toContainEqual(
      expect.objectContaining({ reason: 'rejected', detail: 'ipc_failed' }),
    );
  });

  it('своё сообщение и muted-беседа — причины own/muted в журнале (#811)', () => {
    notifyDesktopMessage(
      messagePayload({
        authorId: ME,
        message: {
          ...messagePayload().message,
          author: { id: ME, displayName: 'Я', avatarUrl: null },
        },
      }),
      queryClientWith({}),
    );
    expect(getPopupDecisions()).toContainEqual(expect.objectContaining({ reason: 'own' }));
    resetPopupDecisionsForTests();

    notifyDesktopMessage(messagePayload(), queryClientWith({ muted: true }));
    expect(getPopupDecisions()).toContainEqual(expect.objectContaining({ reason: 'muted' }));
  });

  it('открытая беседа прокручена вверх — попап приходит с inActiveChat и detail=scrolled_up (#1460)', () => {
    const release = acquireOpenConversation(CONV, { isAtBottom: () => false });
    notifyDesktopMessage(messagePayload(), queryClientWith({}));
    expect(window.nodusDesktop?.showPopup).toHaveBeenCalledWith(
      expect.objectContaining({ conversationId: CONV, inActiveChat: true }),
    );
    expect(getPopupDecisions()).toContainEqual(
      expect.objectContaining({ reason: 'not_active', detail: 'scrolled_up' }),
    );
    release();
  });

  it('открытый тред прокручен вверх — попап ответа приходит с inActiveChat (#1460)', async () => {
    const ROOT = '00000000-0000-4000-8000-000000000077';
    const release = acquireOpenThread(CONV, ROOT, { isAtBottom: () => false });
    const base = messagePayload({ mentionedUserIds: [ME] });
    const payload = { ...base, message: { ...base.message, threadRootId: ROOT } };
    notifyDesktopMessage(payload, queryClientWith({}));
    await flush();
    expect(window.nodusDesktop?.showPopup).toHaveBeenCalledWith(
      expect.objectContaining({ conversationId: CONV, threadRootId: ROOT, inActiveChat: true }),
    );
    expect(getPopupDecisions()).toContainEqual(
      expect.objectContaining({ reason: 'not_active', detail: 'scrolled_up' }),
    );
    release();
  });

  it('#2021: уважает паузу, матрицу категорий, following=false, muteMode=sound_only и пробивает mute @упоминанием/reply', () => {
    // 1. Пауза фокуса глушит обычные, но urgent пробивает.
    syncNotificationDeliveryPrefs({
      dndEnabled: false,
      dndStart: '22:00',
      dndEnd: '08:00',
      pauseUntil: new Date(Date.now() + 3600_000).toISOString(),
    });
    notifyDesktopMessage(messagePayload(), queryClientWith({}));
    expect(window.nodusDesktop?.showPopup).not.toHaveBeenCalled();

    notifyDesktopMessage(messagePayload({ urgent: true }), queryClientWith({}));
    expect(window.nodusDesktop?.showPopup).toHaveBeenCalledTimes(1);

    // 2. Снимаем паузу, выключаем пуши категории `groups`: групповой чат молчит, @упоминание приходит.
    vi.mocked(window.nodusDesktop!.showPopup).mockClear();
    syncNotificationDeliveryPrefs({
      dndEnabled: false,
      dndStart: '22:00',
      dndEnd: '08:00',
      pauseUntil: null,
      categories: {
        ...DEFAULT_NOTIFICATION_CATEGORIES,
        groups: { bell: false, push: false, taskbar: true },
      },
    });
    notifyDesktopMessage(
      messagePayload(),
      queryClientWith({}, {}, { type: 'group', title: 'Отдел' }),
    );
    expect(window.nodusDesktop?.showPopup).not.toHaveBeenCalled();

    notifyDesktopMessage(
      messagePayload({ mentionedUserIds: [ME] }),
      queryClientWith({}, {}, { type: 'group', title: 'Отдел' }),
    );
    expect(window.nodusDesktop?.showPopup).toHaveBeenCalledTimes(1);

    // 3. В muted-чате @упоминание и прямой reply пробивают тишину; muteMode=sound_only показывает попап.
    vi.mocked(window.nodusDesktop!.showPopup).mockClear();
    resetNotificationDeliveryPrefs();
    syncNotificationDeliveryPrefs({ dndEnabled: false, pauseUntil: null });
    notifyDesktopMessage(
      messagePayload({ mentionedUserIds: [ME] }),
      queryClientWith({ muted: true }, {}, { type: 'group', title: 'Отдел' }),
    );
    expect(window.nodusDesktop?.showPopup).toHaveBeenCalledTimes(1);

    vi.mocked(window.nodusDesktop!.showPopup).mockClear();
    notifyDesktopMessage(
      messagePayload(),
      queryClientWith(
        { muted: false },
        {},
        { type: 'group', title: 'Отдел', muteMode: 'sound_only' },
      ),
    );
    expect(window.nodusDesktop?.showPopup).toHaveBeenCalledTimes(1);

    // 4. В `project_node` при `following: false` обычные сообщения молчат.
    vi.mocked(window.nodusDesktop!.showPopup).mockClear();
    notifyDesktopMessage(
      messagePayload(),
      queryClientWith({}, {}, { type: 'project_node', title: 'Папка КР', following: false }),
    );
    expect(window.nodusDesktop?.showPopup).not.toHaveBeenCalled();

    // 5. Истёкший `mutedUntil` снимает тишину автоматически без F5 даже при stale `muted: true`.
    vi.mocked(window.nodusDesktop!.showPopup).mockClear();
    notifyDesktopMessage(
      messagePayload(),
      queryClientWith(
        { muted: true },
        {},
        { type: 'group', title: 'Отдел', mutedUntil: new Date(Date.now() - 60_000).toISOString() },
      ),
    );
    expect(window.nodusDesktop?.showPopup).toHaveBeenCalledTimes(1);
  });

  it('#2021: при холодном кэше догружает состояние беседы по GET /chat/conversations/:id и соблюдает muted', async () => {
    apiMock.mockReset();
    apiMock.mockResolvedValueOnce({
      id: CONV,
      type: 'group',
      title: 'Общий отдел',
      muted: true,
      mutedUntil: null,
      muteMode: 'all',
      snoozed: false,
      following: true,
      myLastReadSeq: 0,
    });
    const coldClient = new QueryClient();
    notifyDesktopMessage(messagePayload(), coldClient);
    await flush();
    expect(apiMock).toHaveBeenCalledWith(`/chat/conversations/${CONV}`);
    expect(window.nodusDesktop?.showPopup).not.toHaveBeenCalled();
    expect(getPopupDecisions()).toContainEqual(expect.objectContaining({ reason: 'muted' }));
  });

  it('#2021: fetchConversationForPopup кэширует null при 404, но не отравляет кэш при 5xx', async () => {
    apiMock.mockReset();
    const qc = new QueryClient();
    apiMock.mockRejectedValueOnce(new ApiError('INTERNAL', 'Internal', 500));
    await expect(fetchConversationForPopup(qc, CONV)).resolves.toBeNull();
    expect(qc.getQueryData(chatKeys.conversationLookup(CONV))).toBeUndefined();

    apiMock.mockRejectedValueOnce(new ApiError('NOT_FOUND', 'Not found', 404));
    await expect(fetchConversationForPopup(qc, CONV)).resolves.toBeNull();
    expect(qc.getQueryData(chatKeys.conversationLookup(CONV))).toBeNull();
  });
});
