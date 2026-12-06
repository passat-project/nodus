import { describe, expect, it } from 'vitest';

import type {
  ChatEpisodeMessage,
  ChatEpisodeScopeSnapshot,
} from '../../chat/chat-episode-reader.port.js';
import { buildChatEpisodeChunks } from './chat-episode-chunker.js';

const CONV_ID = '11111111-1111-4111-8111-111111111111';
const USER_1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

/** Создаёт сообщение для проверки сложных границ эпизодов и `subBucketBeforeMs` (#1269). */
function makeMsg(
  id: string,
  seq: number,
  minute: number,
  primaryText: string,
  threadRootId: string | null = null,
): ChatEpisodeMessage {
  const createdAt = new Date(Date.UTC(2026, 11, 6, 10, 0, 0) + minute * 60_000);
  return {
    id,
    conversationId: CONV_ID,
    seq,
    threadRootId,
    authorId: USER_1,
    authorName: 'Иванов Иван',
    primaryText,
    attachmentNames: [],
    createdAt,
    updatedAt: createdAt,
  };
}

describe('Сложные границы эпизодов (`subBucketBeforeMs` и поэпизодный порог шума треда, #1269)', () => {
  it('subBucketBeforeMs режет предыдущий час-марафон по 10-мин подбакетам, а новый час по 60-мин', () => {
    const scope: ChatEpisodeScopeSnapshot = {
      conversationId: CONV_ID,
      threadRootId: null,
      conversationType: 'group',
      conversationLabel: 'Отдел ГИП',
      confidential: false,
      deleted: false,
      threadRootMessage: null,
      subBucketBeforeMs: Date.UTC(2026, 11, 6, 11, 0, 0),
      messages: [
        makeMsg(
          '00000000-0000-4000-8000-000000000911',
          1,
          55,
          'Конец ультра-марафона 10:55 по согласованию сметы вентиляционных систем.',
        ),
        makeMsg(
          '00000000-0000-4000-8000-000000000912',
          2,
          61,
          'Начало нового часа 11:01 по согласованию графика поставок оборудования.',
        ),
        makeMsg(
          '00000000-0000-4000-8000-000000000913',
          3,
          72,
          'Продолжение того же эпизода в 11:12 (пауза 11 мин ≤ 12 мин, внутри часа).',
        ),
      ],
      coveredMessageIds: [],
    };
    const chunks = buildChatEpisodeChunks(scope);
    expect(chunks).toHaveLength(2);
    expect(chunks[1]!.clusterMessageIds).toEqual([
      '00000000-0000-4000-8000-000000000912',
      '00000000-0000-4000-8000-000000000913',
    ]);
  });

  it('поэпизодный порог шума в треде отбрасывает изолированный «Ок», сохраняя осмысленный эпизод', () => {
    const rootId = '00000000-0000-4000-8000-000000000200';
    const rootMsg = makeMsg(rootId, 1, 0, 'Согласование марки бетона фундамента');
    const scope: ChatEpisodeScopeSnapshot = {
      conversationId: CONV_ID,
      threadRootId: rootId,
      conversationType: 'group',
      conversationLabel: 'Отдел ГИП',
      confidential: false,
      deleted: false,
      threadRootMessage: rootMsg,
      messages: [
        makeMsg(
          '00000000-0000-4000-8000-000000000201',
          2,
          5,
          'Подтверждаю бетон класса В30 W8 F200 по проекту конструктива корпуса Б.',
          rootId,
        ),
        makeMsg('00000000-0000-4000-8000-000000000202', 3, 40, 'Ок +', rootId),
      ],
      coveredMessageIds: [],
    };
    const chunks = buildChatEpisodeChunks(scope);
    expect(chunks).toHaveLength(1);
    expect(chunks[0]!.hasRootContext).toBe(true);
    expect(chunks[0]!.clusterMessageIds).toEqual(['00000000-0000-4000-8000-000000000201']);

    // Если 1-й эпизод шумовой («Принял» < 60), `epIdx === 1` НЕ получает `hasRootContext` —
    // иначе при правке корня длинного треда (> 400) `deleteEditedMessageTextById` снёс бы чужой эпизод (#1269).
    const noisyFirstChunks = buildChatEpisodeChunks({
      ...scope,
      messages: [
        makeMsg('00000000-0000-4000-8000-000000000203', 2, 1, 'Принял', rootId),
        makeMsg(
          '00000000-0000-4000-8000-000000000204',
          3,
          30,
          'Подтверждаю бетон класса В30 W8 F200 после проверки спецификации.',
          rootId,
        ),
      ],
    });
    expect(noisyFirstChunks).toHaveLength(1);
    expect(noisyFirstChunks[0]!.hasRootContext).toBe(false);
  });
});
