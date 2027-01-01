// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ui, type ChatMessage, type TaskResultFile } from '@nodus/contracts';

import { useJumpStore } from '../chat/jump-store.js';
import { ViewerHostProvider } from '../files/viewer-host.js';
import { TaskResultView } from './task-result-view.js';

const mockLookup = vi.fn<() => { data: { items: ChatMessage[] } | undefined }>(() => ({
  data: undefined,
}));

vi.mock('../chat/message-lookup-api.js', () => ({
  useMessagesLookup: () => mockLookup(),
}));

const FILE_PDF: TaskResultFile = {
  id: '11111111-1111-4111-8111-111111111111',
  fileId: '22222222-2222-4222-8222-222222222222',
  name: 'Смета_итог.pdf',
  mime: 'application/pdf',
  size: 204_800,
  previewKind: 'pdf',
  url: '/signed/file-1',
  pdfUrl: null,
};

function makeChatMessage(overrides: Partial<ChatMessage> = {}): ChatMessage {
  return {
    id: '33333333-3333-4333-8333-333333333333',
    conversationId: 'conv-1',
    seq: 10,
    clientMessageId: 'cm-1',
    author: { id: 'u1', displayName: 'Иван Иванов', avatarUrl: null },
    text: 'Выполнено по проекту КЖ',
    replyToId: null,
    reply: null,
    deletedAt: null,
    pinned: false,
    forwardedFrom: null,
    threadRootId: null,
    threadRepliesCount: 0,
    reactions: [],
    attachments: [],
    editedAt: null,
    readAt: null,
    readBy: [],
    urgent: false,
    mentionedUserIds: [],
    linkPreview: null,
    createdAt: '2026-12-24T14:00:00.000Z',
    ...overrides,
  };
}

describe('TaskResultView (#1848)', () => {
  afterEach(() => {
    cleanup();
  });

  beforeEach(() => {
    mockLookup.mockReturnValue({ data: undefined });
    useJumpStore.setState({ target: null });
  });

  it('рендерит форматированный Markdown без сырого синтаксиса и кликабельные файлы с размером', () => {
    const open = vi.fn();
    render(
      <ViewerHostProvider open={open}>
        <TaskResultView
          conversationId="conv-1"
          result={{
            text: '**Согласовано** с ГИПом',
            messageIds: [],
            files: [FILE_PDF],
          }}
        />
      </ViewerHostProvider>,
    );

    expect(screen.getByText('Согласовано').tagName).toBe('STRONG');
    expect(screen.queryByText('**Согласовано**')).toBeNull();
    expect(screen.getByText('Смета_итог.pdf')).toBeTruthy();
    expect(screen.getByText('200 КБ')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /Смета_итог\.pdf/ }));
    expect(open).toHaveBeenCalledWith(
      expect.objectContaining({ fileId: FILE_PDF.fileId, name: 'Смета_итог.pdf' }),
    );
  });

  it('в сценарии «из сообщения чата» цитирует сообщение и прыгает к нему по клику без дублирования текста', () => {
    const msg = makeChatMessage({ text: 'Отправил чертежи заказчику' });
    mockLookup.mockReturnValue({ data: { items: [msg] } });
    const onOpenChat = vi.fn();

    render(
      <ViewerHostProvider open={vi.fn()}>
        <TaskResultView
          conversationId="conv-1"
          onOpenChat={onOpenChat}
          result={{ text: '', messageIds: [msg.id] }}
        />
      </ViewerHostProvider>,
    );

    expect(screen.getByText('Отправил чертежи заказчику')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: ui.tasks.resultJumpToMessage }));
    expect(onOpenChat).toHaveBeenCalledTimes(1);
    expect(useJumpStore.getState().target).toMatchObject({
      conversationId: 'conv-1',
      messageId: msg.id,
    });
  });

  it('дедуплицирует совпадающий текст мигрированной записи из сообщения чата', () => {
    const msg = makeChatMessage({ text: 'Готово к выдаче' });
    mockLookup.mockReturnValue({ data: { items: [msg] } });

    render(
      <ViewerHostProvider open={vi.fn()}>
        <TaskResultView
          conversationId="conv-1"
          result={{ text: 'Готово к выдаче', messageIds: [msg.id] }}
        />
      </ViewerHostProvider>,
    );

    expect(screen.getAllByText('Готово к выдаче')).toHaveLength(1);
    expect(screen.getByRole('button', { name: ui.tasks.resultJumpToMessage })).toBeTruthy();
  });

  it('фильтрует выбранные вложения сообщения по attachmentIds (#965) и поддерживает prefetchedMessages без повторного запроса', () => {
    const msg = makeChatMessage({
      text: 'Документы',
      attachments: [
        {
          id: 'att-1',
          kind: 'file',
          fileId: 'f-1',
          name: 'Выбранный.pdf',
          mime: 'application/pdf',
          size: 1024,
          url: '/signed/f1',
          thumbnailUrl: null,
          width: null,
          height: null,
          durationMs: null,
          previewKind: 'pdf',
          pdfUrl: null,
        } as unknown as ChatMessage['attachments'][number],
        {
          id: 'att-2',
          kind: 'file',
          fileId: 'f-2',
          name: 'Лишний.pdf',
          mime: 'application/pdf',
          size: 2048,
          url: '/signed/f2',
          thumbnailUrl: null,
          width: null,
          height: null,
          durationMs: null,
          previewKind: 'pdf',
          pdfUrl: null,
        } as unknown as ChatMessage['attachments'][number],
      ],
    });
    const prefetched = new Map<string, ChatMessage>([[msg.id, msg]]);

    render(
      <ViewerHostProvider open={vi.fn()}>
        <TaskResultView
          conversationId="conv-1"
          prefetchedMessages={prefetched}
          result={{ text: '', messageIds: [msg.id], attachmentIds: ['att-1'] }}
        />
      </ViewerHostProvider>,
    );

    expect(screen.getByText('Выбранный.pdf')).toBeTruthy();
    expect(screen.queryByText('Лишний.pdf')).toBeNull();
  });

  it('не показывает текст сообщения-носителя файла как отдельную цитату, если у итога есть свой текст (#2090)', () => {
    const msg = makeChatMessage({
      text: 'Старый текст из чата',
      attachments: [
        {
          id: 'att-1',
          kind: 'file',
          fileId: 'f-1',
          name: 'Акт.pdf',
          mime: 'application/pdf',
          size: 1024,
          url: '/signed/f1',
          thumbnailUrl: null,
          width: null,
          height: null,
          durationMs: null,
          previewKind: 'pdf',
          pdfUrl: null,
        } as unknown as ChatMessage['attachments'][number],
      ],
    });
    const prefetched = new Map<string, ChatMessage>([[msg.id, msg]]);

    render(
      <ViewerHostProvider open={vi.fn()}>
        <TaskResultView
          conversationId="conv-1"
          prefetchedMessages={prefetched}
          result={{
            text: 'Новая версия итога после правки',
            messageIds: [msg.id],
            attachmentIds: ['att-1'],
          }}
        />
      </ViewerHostProvider>,
    );

    expect(screen.getByText('Новая версия итога после правки')).toBeTruthy();
    expect(screen.getByText('Акт.pdf')).toBeTruthy();
    expect(screen.queryByText('Старый текст из чата')).toBeNull();
  });
});
