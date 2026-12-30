// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { ChatMessage, ConversationListItem, MessageAttachment } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

import { ConversationRowPreview, shortenFileNameForPreview } from './conversation-row-preview.js';

/** Превью вложений в списке чатов (#2034): файл без подписи — «Файл: имя.расширение». */

afterEach(cleanup);

function makeMessage(extra?: Partial<ChatMessage>): ChatMessage {
  return {
    id: 'm1',
    conversationId: 'c1',
    seq: 1,
    clientMessageId: 'cm-1',
    author: { id: 'u1', displayName: 'Иванов Иван', avatarUrl: null },
    text: '',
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
    kind: 'text',
    block: null,
    createdAt: '2026-12-12T10:00:00Z',
    ...extra,
  };
}

function makeAttachment(kind: MessageAttachment['kind'], name: string): MessageAttachment {
  return {
    id: 'a1',
    fileId: '00000000-0000-4000-8000-000000000001',
    name,
    size: 1000,
    mime: 'application/octet-stream',
    kind,
    url: null,
    thumbnailUrl: null,
    previewKind: kind === 'image' ? 'image' : kind === 'video' ? 'video' : 'file',
    pdfUrl: null,
    width: null,
    height: null,
  };
}

function makeConversation(lastMessage: ChatMessage | null): ConversationListItem {
  return {
    id: 'c1',
    type: 'group',
    title: 'Чат',
    avatarUrl: null,
    myRole: 'member',
    permissions: {
      post: 'member',
      addMembers: 'admin',
      removeMembers: 'admin',
      changeInfo: 'admin',
      manageSettings: 'owner',
    },
    draft: null,
    visibility: null,
    description: null,
    project: null,
    task: null,
    letter: null,
    membersPreview: [],
    membersCount: 2,
    lastMessage,
    lastActivityAt: '2026-12-12T10:00:00Z',
    unreadCount: 0,
    unread: { urgent: 0, important: 0, normal: 0, quiet: 0 },
    following: true,
    entityClosed: false,
    myLastReadSeq: 1,
    pinned: false,
    muted: false,
    snoozed: false,
    hidden: false,
  };
}

describe('ConversationRowPreview — вложения (#2034)', () => {
  it('для файла без подписи показывает «Файл: имя.расширение»', () => {
    const fileMsg = makeMessage({ attachments: [makeAttachment('file', 'Смета.xlsx')] });
    const { container, rerender } = render(
      <ConversationRowPreview conversation={makeConversation(fileMsg)} />,
    );
    expect(container.textContent).toBe('Файл: Смета.xlsx');

    // Файл без расширения — как есть.
    rerender(
      <ConversationRowPreview
        conversation={makeConversation({
          ...fileMsg,
          attachments: [makeAttachment('file', 'Смета')],
        })}
      />,
    );
    expect(container.textContent).toBe('Файл: Смета');

    // Однострочный режим (строки проектов/задач) — то же превью.
    rerender(
      <ConversationRowPreview
        singleLine
        conversation={makeConversation({
          ...fileMsg,
          attachments: [makeAttachment('file', 'Смета.xlsx')],
        })}
      />,
    );
    expect(container.textContent).toBe('Файл: Смета.xlsx');
  });

  it('для файла с подписью показывает подпись, а не имя файла', () => {
    const msg = makeMessage({
      text: 'Во вложении смета',
      attachments: [makeAttachment('file', 'Смета.xlsx')],
    });
    const { container } = render(<ConversationRowPreview conversation={makeConversation(msg)} />);
    expect(container.textContent).toContain('Во вложении смета');
    expect(container.textContent).not.toContain('Смета.xlsx');
  });

  it('длинное имя файла сокращается с сохранением расширения в конце', () => {
    const longName =
      'Очень-длинное-название-файла-итоговой-сметы-на-согласование-итоговый-вариант-2026.docx';
    const shortened = shortenFileNameForPreview(longName, 56);
    expect(shortened.length).toBeLessThanOrEqual(56);
    expect(shortened).toContain('…');
    expect(shortened.endsWith('.docx')).toBe(true);

    const { container, rerender } = render(
      <ConversationRowPreview
        conversation={makeConversation(
          makeMessage({ attachments: [makeAttachment('file', longName)] }),
        )}
      />,
    );
    expect(container.textContent).toMatch(/^Файл: .+\.docx$/);
    expect(container.textContent).toContain('…');

    // Однострочный режим — свой, более короткий бюджет, расширение тоже на месте.
    rerender(
      <ConversationRowPreview
        singleLine
        conversation={makeConversation(
          makeMessage({ attachments: [makeAttachment('file', longName)] }),
        )}
      />,
    );
    expect(container.textContent).toMatch(/^Файл: .+\.docx$/);
    expect(container.textContent!.length).toBeLessThanOrEqual('Файл: '.length + 22);
  });

  it('shortenFileNameForPreview: короткое имя не трогает, файл без расширения сокращает в середине', () => {
    expect(shortenFileNameForPreview('Смета.pdf', 56)).toBe('Смета.pdf');
    expect(shortenFileNameForPreview('Очень-длинное-имя-без-расширения-2026', 20)).toBe(
      'Очень-длин…ения-2026',
    );
    // Скрытый файл (точка в начале) — точка не считается расширением.
    expect(shortenFileNameForPreview('.env-очень-длинное-имя', 12)).toBe('.env-о…е-имя');
    // Эмодзи и variation selector не рвутся посередине (без «�»/одиноких суррогатов).
    const emojiName = `${'a'.repeat(24)}😀${'b'.repeat(30)}.docx`;
    const emojiShort = shortenFileNameForPreview(emojiName, 56);
    expect(emojiShort.endsWith('.docx')).toBe(true);
    expect(() => encodeURIComponent(emojiShort)).not.toThrow();
    expect([...emojiShort]).not.toContain('\uFFFD');
    const emojiCompound = `${'a'.repeat(18)}🏗️${'b'.repeat(20)}.xlsx`;
    const compoundShort = shortenFileNameForPreview(emojiCompound, 22);
    expect(compoundShort.endsWith('.xlsx')).toBe(true);
    expect(() => encodeURIComponent(compoundShort)).not.toThrow();
  });

  it('фото, видео, голосовые и стикеры сохраняют прежние подписи', () => {
    const cases: Array<[MessageAttachment['kind'], string, string]> = [
      ['image', 'foto.png', 'Фото'],
      ['video', 'roll.mp4', 'Видео'],
      ['voice', 'voice.ogg', ui.chat.voice],
      ['sticker', 'sticker.webp', ui.chat.stickerPreview],
    ];
    for (const [kind, name, expected] of cases) {
      const { container, unmount } = render(
        <ConversationRowPreview
          conversation={makeConversation(
            makeMessage({ attachments: [makeAttachment(kind, name)] }),
          )}
        />,
      );
      expect(container.textContent).toBe(expected);
      unmount();
    }
  });
});
