import { describe, expect, it, vi } from 'vitest';

import { MessageDtoMapper } from '../messages/message-dto.mapper.js';
import { VaultWriteRepository } from '../vault/vault-write.repository.js';
import { computeWaveformFromPcm16 } from './voice-validation.js';

/**
 * Регрессионные тесты по замечаниям валидации #1172:
 * - broadcast `toFreshDto` отдаёт `listened: false` для голосовых (не привязан к зрителю);
 * - `VaultWriteRepository.attachmentKindsByMessages` учитывает `kind = 'voice'` в `audio`;
 * - `computeWaveformFromPcm16` считает пики из mono s16le PCM.
 */

describe('Голосовые — broadcast, витрина и PCM-волна (#1172)', () => {
  it('toFreshDto отдаёт listened=false в общем broadcast-DTO события chat.message_sent', async () => {
    const userProfiles = {
      findRefs: vi.fn(async () => [{ id: 'author-1', displayName: 'Автор', avatarUrl: null }]),
    };
    const signedUrls = { fileContentUrl: (id: string) => `/api/v1/files/${id}/content` };
    const mapper = new MessageDtoMapper(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      userProfiles as never,
      signedUrls as never,
      {} as never,
    );

    const dto = await mapper.toFreshDto(
      {
        id: 'msg-1',
        conversationId: 'conv-1',
        seq: 1n,
        clientMessageId: 'cid-1',
        authorId: 'author-1',
        text: '',
        replyToId: null,
        replySnapshot: null,
        threadRootId: null,
        editedAt: null,
        deletedAt: null,
        fwdAuthorId: null,
        fwdConversationId: null,
        fwdMessageId: null,
        fwdConversationTitle: null,
        fwdOriginalCreatedAt: null,
        urgent: false,
        mentionedUserIds: [],
        everMentionedUserIds: [],
        kind: 'text',
        payload: null,
        createdAt: new Date('2026-12-01T10:00:00Z'),
      } as never,
      {
        viewerId: 'author-1',
        members: [],
        replyOriginal: null,
        attachments: [
          {
            id: 'att-1',
            fileId: 'file-1',
            name: 'voice.webm',
            size: 4096,
            mime: 'audio/webm',
            kind: 'voice',
            thumbFileId: null,
            width: null,
            height: null,
            durationMs: 8_000,
            waveform: [20, 60, 90],
            transcriptStatus: 'none',
            transcriptText: null,
            stickerPackId: null,
            stickerPackTitle: null,
            stickerEmoji: null,
            sortOrder: 0,
            fileMime: 'audio/webm',
            fileSize: 4096,
            pdfFileId: null,
          } as never,
        ],
      },
    );

    expect(dto.attachments[0]?.kind).toBe('voice');
    expect(dto.attachments[0]?.listened).toBe(false);
  });

  it('VaultWriteRepository.attachmentKindsByMessages включает kind=voice в категорию audio', async () => {
    const repo = new VaultWriteRepository();
    const queryRaw = vi.fn<(sql: unknown) => Promise<unknown[]>>(async () => [
      { message_id: 'msg-1', image: 0n, video: 0n, audio: 1n, document: 0n },
    ]);
    const map = await repo.attachmentKindsByMessages({ $queryRaw: queryRaw } as never, ['msg-1']);

    expect(map.get('msg-1')).toEqual({ image: 0, video: 0, audio: 1, document: 0 });
    const sqlArg = queryRaw.mock.calls[0]?.[0] as { strings?: string[] } | undefined;
    const rawSql = sqlArg?.strings?.join(' ') ?? '';
    expect(rawSql).toContain("kind = 'voice'");
    expect(rawSql).toContain("'image', 'video', 'voice', 'file'");
  });

  it('computeWaveformFromPcm16 строит нормализованные пики из 16-bit PCM и null на пустом буфере', () => {
    expect(computeWaveformFromPcm16(Buffer.alloc(0), 16)).toBeNull();
    const buf = Buffer.alloc(64 * 2);
    for (let i = 0; i < 64; i += 1) {
      buf.writeInt16LE(i < 32 ? 24_000 : 3_000, i * 2);
    }
    const peaks = computeWaveformFromPcm16(buf, 8);
    expect(peaks).toHaveLength(8);
    expect(peaks![0]!).toBeGreaterThan(peaks![7]!);
  });
});
