// @vitest-environment jsdom
import { QueryClient } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { NotificationSnapshot } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

import { desktopFlashTaskbar, desktopShowPopup } from './desktop-bridge.js';
import { notifyDesktopJournal } from './journal-popup.js';
import { notifyDesktopLetter } from './letter-popup.js';
import { isUserActive } from '../attention/attention-store.js';
import { isOpenConversationAtBottom } from '../chat/open-conversation.js';

vi.mock('./desktop-bridge.js', () => ({
  isDesktopShell: () => true,
  desktopShowPopup: vi.fn(() => Promise.resolve('sent')),
  desktopFlashTaskbar: vi.fn(),
}));
vi.mock('./letter-popup.js', () => ({ notifyDesktopLetter: vi.fn() }));
vi.mock('../api-client.js', () => ({
  api: vi.fn(() => Promise.reject(new Error('lookup недоступен'))),
}));
vi.mock('../auth-store.js', () => ({
  useAuthStore: { getState: () => ({ user: { id: ME } }) },
}));
vi.mock('../attention/attention-store.js', () => ({
  isUserActive: vi.fn(() => false),
  getAttention: () => ({ systemLocked: false }),
}));
vi.mock('../attention/modal-layers.js', () => ({ isModalLayerOpen: () => false }));
vi.mock('../chat/open-conversation.js', () => ({
  getOpenConversation: vi.fn(() => null),
  isOpenConversationAtBottom: vi.fn(() => false),
}));

const ME = '22222222-2222-4222-8222-222222222222';
const CONV = '33333333-3333-4333-8333-333333333333';
const MSG = '44444444-4444-4444-8444-444444444444';

function snap(kind: NotificationSnapshot['kind']): NotificationSnapshot {
  return {
    notificationId: 'n1',
    userId: ME,
    priority: 'high',
    kind,
    sourceId: CONV,
    conversationId: CONV,
    conversationTitle: 'Беседа',
    messageId: MSG,
    threadRootId: null,
    preview: 'новый текст',
    actorName: 'Иван Петров',
  };
}

const qc = new QueryClient();

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(isUserActive).mockReturnValue(false);
  vi.mocked(isOpenConversationAtBottom).mockReturnValue(false);
});

describe('notifyDesktopJournal: kinds без живого попапа (#880)', () => {
  it('правка сообщения показывает попап (не urgent) и мигает таскбаром', async () => {
    notifyDesktopJournal(snap('chat.message_edited'), 0, qc);
    await vi.waitFor(() => expect(desktopShowPopup).toHaveBeenCalledTimes(1));
    const payload = vi.mocked(desktopShowPopup).mock.calls[0]![0] as Record<string, unknown>;
    // Неймспейс edit: — не collides с живым попапом сообщения (дедуп стека).
    expect(payload.id).toBe(`edit:${MSG}`);
    expect(payload.conversationId).toBe(CONV);
    expect(payload.urgent).toBe(false);
    // #1079: имя автора — заголовком, текст — «Изменено: …» (lookup недоступен
    // — имя из снимка, без аватара).
    expect(payload.title).toBe('Иван Петров');
    expect(payload.preview).toBe(ui.desktop.popupEdited('новый текст'));
    expect(desktopFlashTaskbar).toHaveBeenCalledWith(false);
  });

  it('правка в открытой активной беседе у низа — тишина (смотрю в чат)', () => {
    vi.mocked(isUserActive).mockReturnValue(true);
    vi.mocked(isOpenConversationAtBottom).mockReturnValue(true);
    notifyDesktopJournal(snap('chat.message_edited'), 0, qc);
    expect(desktopShowPopup).not.toHaveBeenCalled();
  });

  it('повтор срочного (attempt>0) показывает статичный urgent-попап', () => {
    notifyDesktopJournal(snap('urgent.message'), 2, qc);
    expect(desktopShowPopup).toHaveBeenCalledTimes(1);
    const payload = vi.mocked(desktopShowPopup).mock.calls[0]![0] as Record<string, unknown>;
    expect(payload.id).toBe(MSG);
    expect(payload.urgent).toBe(true);
    expect(desktopFlashTaskbar).toHaveBeenCalledWith(true);
  });

  it('повтор срочного в открытой активной беседе у низа — тишина (#300, включая Важное)', () => {
    vi.mocked(isUserActive).mockReturnValue(true);
    vi.mocked(isOpenConversationAtBottom).mockReturnValue(true);
    notifyDesktopJournal(snap('urgent.message'), 2, qc);
    expect(desktopShowPopup).not.toHaveBeenCalled();
    expect(desktopFlashTaskbar).not.toHaveBeenCalled();
  });

  it('повтор срочного в открытой беседе при прокрутке вверх — попап приходит (#1460)', () => {
    vi.mocked(isUserActive).mockReturnValue(true);
    vi.mocked(isOpenConversationAtBottom).mockReturnValue(false);
    notifyDesktopJournal(snap('urgent.message'), 2, qc);
    expect(desktopShowPopup).toHaveBeenCalledTimes(1);
    expect(desktopFlashTaskbar).toHaveBeenCalledWith(true);
  });

  it('первичное срочное (attempt=0) не дублирует живой путь', () => {
    notifyDesktopJournal(snap('urgent.message'), 0, qc);
    expect(desktopShowPopup).not.toHaveBeenCalled();
  });

  it('новое сообщение (chat.direct_message) не дублирует живой путь', () => {
    notifyDesktopJournal(snap('chat.direct_message'), 0, qc);
    expect(desktopShowPopup).not.toHaveBeenCalled();
  });

  it('письмо делегируется notifyDesktopLetter', () => {
    const event = snap('letter.arrived');
    notifyDesktopJournal(event, 0, qc);
    expect(notifyDesktopLetter).toHaveBeenCalledWith(event);
  });

  it('чужое уведомление (userId не я) не показывается', () => {
    notifyDesktopJournal(
      { ...snap('chat.message_edited'), userId: '99999999-9999-4999-8999-999999999999' },
      0,
      qc,
    );
    expect(desktopShowPopup).not.toHaveBeenCalled();
  });

  it('уведомления по задаче и проекту (priority !== low) показывают десктопный попап с taskId / projectId (#1416)', () => {
    const taskSnap: NotificationSnapshot = {
      ...snap('task.stage_action'),
      priority: 'medium',
      sourceType: 'task',
      sourceId: '55555555-5555-4555-8555-555555555555',
      conversationId: null,
      messageId: null,
      subjectTitle: 'Согласование КМД',
      preview: 'Требуется ваше действие на текущей стадии',
      actorAvatarUrl: '/api/v1/files/avatar-1/content?sig=abc',
    };
    notifyDesktopJournal(taskSnap, 0, qc);
    expect(desktopShowPopup).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'n1',
        taskId: '55555555-5555-4555-8555-555555555555',
        title: 'Согласование КМД',
        preview: 'Требуется ваше действие на текущей стадии · Иван Петров',
        avatarUrl: `${window.location.origin}/api/v1/files/avatar-1/content?sig=abc`,
        canReply: false,
      }),
    );

    vi.mocked(desktopShowPopup).mockClear();
    const projectSnap: NotificationSnapshot = {
      ...snap('project.action_required'),
      priority: 'medium',
      sourceType: 'project',
      sourceId: '66666666-6666-4666-8666-666666666666',
      conversationId: null,
      messageId: null,
      subjectTitle: 'Договор 1',
      preview: 'Согласование',
    };
    notifyDesktopJournal(projectSnap, 0, qc);
    expect(desktopShowPopup).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'n1',
        projectId: '66666666-6666-4666-8666-666666666666',
        title: 'Договор 1',
        preview: 'Согласование · Иван Петров',
        canReply: false,
      }),
    );

    // Тихое уведомление (priority = low) не показывает попап.
    vi.mocked(desktopShowPopup).mockClear();
    notifyDesktopJournal({ ...projectSnap, kind: 'project.stage_changed', priority: 'low' }, 0, qc);
    expect(desktopShowPopup).not.toHaveBeenCalled();
  });

  it('новое @упоминание, рождённое правкой (sourceUpdatedAt), поднимает попап с priority=high (#1624)', async () => {
    vi.mocked(desktopShowPopup).mockClear();
    const mentionSnap: NotificationSnapshot = {
      ...snap('chat.mention'),
      priority: 'high',
      sourceUpdatedAt: '2026-12-16T12:00:00.000Z',
      preview: '@Анна посмотри смету',
    };
    notifyDesktopJournal(mentionSnap, 0, qc);
    await vi.waitFor(() => {
      expect(desktopShowPopup).toHaveBeenCalledWith(
        expect.objectContaining({
          id: `edit:${mentionSnap.messageId}`,
          priority: 'high',
          preview: '@Анна посмотри смету',
        }),
      );
    });
  });

  it('chat.message_edited с priority=low при холодном кэше бесед не поднимает попап (#1624)', () => {
    vi.mocked(desktopShowPopup).mockClear();
    const coldQc = new QueryClient();
    notifyDesktopJournal(
      {
        ...snap('chat.message_edited'),
        priority: 'low',
        sourceUpdatedAt: '2026-12-16T12:00:00.000Z',
      },
      0,
      coldQc,
    );
    expect(desktopShowPopup).not.toHaveBeenCalled();
  });

  it('при masked: true обезличивает уведомления задач и повторы срочных (W15-12)', () => {
    vi.mocked(desktopShowPopup).mockClear();
    notifyDesktopJournal(
      {
        ...snap('task.deadline_changed'),
        sourceType: 'task',
        sourceId: '55555555-5555-4555-8555-555555555555',
        subjectTitle: 'Секретный договор',
        masked: true,
      },
      0,
      qc,
    );
    expect(desktopShowPopup).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'Nodus',
        preview: ui.mobile.push.redactedGeneric,
        avatarUrl: undefined,
        canReply: false,
      }),
    );

    vi.mocked(desktopShowPopup).mockClear();
    notifyDesktopJournal({ ...snap('urgent.message'), masked: true }, 2, qc);
    expect(desktopShowPopup).toHaveBeenCalledWith(
      expect.objectContaining({
        title: `${ui.notifications.priorityUrgent}: Nodus`,
        preview: ui.mobile.push.redactedGeneric,
        urgent: true,
        canReply: false,
      }),
    );
  });

  it('реакция на сообщение (chat.reaction) показывает попап (canReply=false), уважает тишину и маскировку (#1845)', () => {
    vi.mocked(desktopShowPopup).mockClear();
    notifyDesktopJournal(
      {
        ...snap('chat.reaction'),
        priority: 'medium',
        preview: '👍 «Согласуйте фасад»',
      },
      0,
      qc,
    );
    expect(desktopShowPopup).toHaveBeenCalledWith(
      expect.objectContaining({
        id: `reaction:${MSG}:n1`,
        conversationId: CONV,
        priority: 'medium',
        urgent: false,
        canReply: false,
      }),
    );

    // Заглушённая/тихая или в активном открытом чате у низа — попап не всплывает.
    vi.mocked(desktopShowPopup).mockClear();
    notifyDesktopJournal({ ...snap('chat.reaction'), priority: 'low' }, 0, qc);
    notifyDesktopJournal({ ...snap('chat.reaction'), priority: 'medium', silent: true }, 0, qc);
    vi.mocked(isUserActive).mockReturnValue(true);
    vi.mocked(isOpenConversationAtBottom).mockReturnValue(true);
    notifyDesktopJournal({ ...snap('chat.reaction'), priority: 'medium' }, 0, qc);
    expect(desktopShowPopup).not.toHaveBeenCalled();

    // Приватность: masked=true скрывает автора и текст реакции.
    vi.mocked(isUserActive).mockReturnValue(false);
    vi.mocked(isOpenConversationAtBottom).mockReturnValue(false);
    notifyDesktopJournal({ ...snap('chat.reaction'), priority: 'medium', masked: true }, 0, qc);
    expect(desktopShowPopup).toHaveBeenCalledWith(
      expect.objectContaining({
        id: `reaction:${MSG}:n1`,
        title: 'Nodus',
        preview: ui.mobile.push.redactedGeneric,
        canReply: false,
      }),
    );
  });
});
