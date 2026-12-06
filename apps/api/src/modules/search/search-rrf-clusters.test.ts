import { describe, expect, it } from 'vitest';

import {
  docKeyOf,
  fuseHybridCandidatesWithChatClusters,
  SEMANTIC_RRF_K,
  type VectorCandidateChunk,
} from './search-rrf.js';

/** Создаёт текстовый векторный чанк эпизода чата с заданным списком сообщений. */
function makeEpisodeChunk(
  anchorId: string,
  clusterMessageIds: string[],
  content = 'Иванов: По насосу решили?\nПетров: Да, согласовали Grundfos до пятницы.',
): VectorCandidateChunk {
  return {
    sourceType: 'message',
    sourceId: anchorId,
    fileId: null,
    page: null,
    headingSlug: null,
    headingPath: null,
    contextPrefix: '[Чат · Объект Корпус-3]',
    content,
    similarity: 0.89,
    fileKind: null,
    clusterMessageIds,
  };
}

describe('fuseHybridCandidatesWithChatClusters: Parent–Child RRF-склейка чатов (#1269)', () => {
  it('склеивает эпизод с лучшим лексическим сообщением, даёт двойной RRF-буст и подавляет дубли кластера', () => {
    const m1 = '00000000-0000-4000-8000-000000000001';
    const m2 = '00000000-0000-4000-8000-000000000002';
    const m3 = '00000000-0000-4000-8000-000000000003';
    const task1 = '00000000-0000-4000-8000-000000000099';
    const episodeChunk = makeEpisodeChunk(m1, [m1, m2, m3]);

    const { fused, vecByKey } = fuseHybridCandidatesWithChatClusters(
      [
        { sourceType: 'task', sourceId: task1 }, // rankLex = 1
        { sourceType: 'message', sourceId: m3 }, // rankLex = 2
        { sourceType: 'message', sourceId: m2 }, // rankLex = 3 (дубль → подавляется)
      ],
      [episodeChunk],
      10,
    );

    expect(fused.map((c) => c.key)).toEqual([docKeyOf('message', m3), docKeyOf('task', task1)]);
    expect(fused[0]!.rankLex).toBe(2);
    expect(fused[0]!.rankVec).toBe(1);
    expect(fused[0]!.rrfScore).toBeCloseTo(1 / (SEMANTIC_RRF_K + 2) + 1 / (SEMANTIC_RRF_K + 1));
    expect(vecByKey.get(docKeyOf('message', m3))).toBe(episodeChunk);
  });

  it('не воскрешает поглощённый ключ без rankLex при перекрывающихся окнах и сохраняет исходный rankVec', () => {
    const t1 = '00000000-0000-4000-8000-000000000011';
    const r = '00000000-0000-4000-8000-000000000012';
    const m2 = '00000000-0000-4000-8000-000000000013';
    const otherTask = '00000000-0000-4000-8000-000000000014';

    const chunk1 = makeEpisodeChunk(t1, [t1, r]); // vecRank = 1 → привяжется к t1, поглотит r
    const chunk2 = makeEpisodeChunk(r, [r, m2]); // vecRank = 2 → r уже поглощён → fallback на свободное m2 (не воскрешает r!)
    const chunk3: VectorCandidateChunk = {
      sourceType: 'task',
      sourceId: otherTask,
      fileId: null,
      page: null,
      headingSlug: null,
      headingPath: null,
      contextPrefix: '[Задача]',
      content: 'Другая задача',
      similarity: 0.7,
      fileKind: null,
    }; // vecRank = 3

    const { fused } = fuseHybridCandidatesWithChatClusters(
      [
        { sourceType: 'message', sourceId: t1 },
        { sourceType: 'message', sourceId: r },
      ],
      [chunk1, chunk2, chunk3],
      10,
    );

    // `r` НЕ должен воскреснуть без rankLex; `otherTask` сохраняет честный `rankVec = 3`.
    expect(fused.find((c) => c.sourceId === r)).toBeUndefined();
    expect(fused.find((c) => c.sourceId === m2)?.rankVec).toBe(2);
    expect(fused.find((c) => c.sourceId === otherTask)?.rankVec).toBe(3);
  });

  it('файловый чанк на M2 не позволяет последующему эпизоду [M1, M2, M3] уничтожить лексический хит M3', () => {
    const m1 = '00000000-0000-4000-8000-000000000021';
    const m2 = '00000000-0000-4000-8000-000000000022';
    const m3 = '00000000-0000-4000-8000-000000000023';
    const fileChunk: VectorCandidateChunk = {
      sourceType: 'message',
      sourceId: m2,
      fileId: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
      page: 2,
      headingSlug: null,
      headingPath: null,
      contextPrefix: '[Чат · смета.pdf · стр. 2/5]',
      content: 'Смета по монтажу насосной станции',
      similarity: 0.93,
      fileKind: 'pdf',
    };
    const episodeChunk = makeEpisodeChunk(m1, [m1, m2, m3]);

    const { fused } = fuseHybridCandidatesWithChatClusters(
      [
        { sourceType: 'message', sourceId: m2 }, // rankLex = 1
        { sourceType: 'message', sourceId: m3 }, // rankLex = 2
      ],
      [fileChunk, episodeChunk],
      10,
    );

    // `m2` получил `fileChunk` (rankLex=1, rankVec=1), `m3` получил `episodeChunk` (rankLex=2, rankVec=2) — ничего не потеряно!
    expect(fused.map((c) => ({ id: c.sourceId, lex: c.rankLex, vec: c.rankVec }))).toEqual([
      { id: m2, lex: 1, vec: 1 },
      { id: m3, lex: 2, vec: 2 },
    ]);

    // Обратный порядок `[episodeChunk, fileChunk]`: кластер НЕ имеет права занять слот `m2` у файлового чанка!
    const reversed = fuseHybridCandidatesWithChatClusters(
      [
        { sourceType: 'message', sourceId: m2 }, // rankLex = 1
        { sourceType: 'message', sourceId: m3 }, // rankLex = 2
      ],
      [episodeChunk, fileChunk],
      10,
    );
    expect(reversed.vecByKey.get(docKeyOf('message', m2))?.fileId).toBe(fileChunk.fileId);
    expect(reversed.vecByKey.get(docKeyOf('message', m3))).toBe(episodeChunk);
    expect(reversed.fused).toHaveLength(2);
  });

  it('protectedLexKeys не поглощает чужое вложение, но сохраняет rankVec собственного текстового чанка (#1269)', () => {
    const m1 = '00000000-0000-4000-8000-000000000031';
    const m2 = '00000000-0000-4000-8000-000000000032';

    // Случай А: сообщение m1 совпало лексически во вложении (protectedLexKeys) и имеет собственный текстовый чанк.
    const soloChunk = makeEpisodeChunk(m1, [m1]);
    const soloRes = fuseHybridCandidatesWithChatClusters(
      [{ sourceType: 'message', sourceId: m1 }],
      [soloChunk],
      10,
      new Set([docKeyOf('message', m1)]),
    );
    expect(soloRes.fused).toHaveLength(1);
    expect(soloRes.fused[0]!.rankLex).toBe(1);
    expect(soloRes.fused[0]!.rankVec).toBe(1);
    expect(soloRes.vecByKey.get(docKeyOf('message', m1))).toBe(soloChunk);

    // Случай Б: в эпизоде [m1, m2] у m1 обычный текстовый хит, у m2 — хит во вложении (protectedLexKeys): m2 НЕ поглощается!
    const pairChunk = makeEpisodeChunk(m1, [m1, m2]);
    const pairRes = fuseHybridCandidatesWithChatClusters(
      [
        { sourceType: 'message', sourceId: m1 },
        { sourceType: 'message', sourceId: m2 },
      ],
      [pairChunk],
      10,
      new Set([docKeyOf('message', m2)]),
    );
    expect(pairRes.fused.map((c) => c.sourceId)).toEqual([m1, m2]);
    expect(pairRes.fused[0]!.rankVec).toBe(1);
    expect(pairRes.fused[1]!.rankLex).toBe(2);
  });
});
