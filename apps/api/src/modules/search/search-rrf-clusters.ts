import {
  docKeyOf,
  SEMANTIC_RERANK_TOP_N,
  SEMANTIC_RRF_K,
  type RrfFusedCandidate,
  type SearchDocKey,
  type VectorCandidateChunk,
} from './search-rrf.js';

/** Бинарное сравнение строк без локали (совпадает с SQL-курсором). */
function compareCodePoint(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Parent–Child RRF-склейка гибридных кандидатов с учётом чатовых эпизодов и тредов (#1269):
 * - Регистрирует в `vecByKey` все занятые ключи (включая файловые чанки `fileId !== null`),
 *   чтобы кластер не крал и не уничтожал лексические хиты, привязанные к вложениям;
 * - Резервирует не-кластерные ключи (`fileId !== null` и прочие типы) в `nonClusterVecKeys`,
 *   гарантируя, что кластер не перехватит и не поглотит файловый хит независимо от порядка `vecChunks`;
 * - Кластерный чанк никогда не воскрешает поглощённый ключ без `rankLex` и сохраняет исходный
 *   векторный ранг `rankVec` без сжатия (rank compression).
 */
export function fuseHybridCandidatesWithChatClusters(
  lexKeys: readonly SearchDocKey[],
  vecChunks: readonly VectorCandidateChunk[],
  topN = SEMANTIC_RERANK_TOP_N,
  protectedLexKeys?: ReadonlySet<string>,
): { fused: RrfFusedCandidate[]; vecByKey: Map<string, VectorCandidateChunk> } {
  const lexRankByKey = new Map<string, number>();
  for (let i = 0; i < lexKeys.length; i++) {
    const key = docKeyOf(lexKeys[i]!.sourceType, lexKeys[i]!.sourceId);
    if (!lexRankByKey.has(key)) lexRankByKey.set(key, i + 1);
  }

  const absorbedLexKeys = new Set<string>();
  const vecByKey = new Map<string, VectorCandidateChunk>();
  const remappedVecEntries: Array<SearchDocKey & { rankVec: number }> = [];

  // Предварительно резервируем ключи не-кластерных чанков (вложения `fileId !== null` и прочие типы),
  // чтобы кластер эпизода никогда не перехватил и не уничтожил файловый векторный хит (#1269).
  // `protectedLexKeys` (лексические хиты по вложениям `[стр. N]` / `[скриншот]`) держим отдельно:
  // их нельзя поглощать чужим сообщением кластера, но сам собственный текстовый чанк этого
  // сообщения (`chunk.sourceId`) сохраняет право на fallback-привязку и двойной RRF-буст.
  const nonClusterVecKeys = new Set<string>();
  const protectedLex = protectedLexKeys ?? new Set<string>();
  for (const chunk of vecChunks) {
    const isCluster =
      chunk.sourceType === 'message' &&
      chunk.fileId === null &&
      Array.isArray(chunk.clusterMessageIds) &&
      chunk.clusterMessageIds.length > 0;
    if (!isCluster) {
      nonClusterVecKeys.add(docKeyOf(chunk.sourceType, chunk.sourceId));
    }
  }

  for (let vecIdx = 0; vecIdx < vecChunks.length; vecIdx++) {
    const chunk = vecChunks[vecIdx]!;
    const rankVec = vecIdx + 1;
    const isChatCluster =
      chunk.sourceType === 'message' &&
      chunk.fileId === null &&
      Array.isArray(chunk.clusterMessageIds) &&
      chunk.clusterMessageIds.length > 0;

    let targetId: string | null = chunk.sourceId;

    if (isChatCluster) {
      let bestId: string | null = null;
      let bestRank = Number.POSITIVE_INFINITY;
      const freeClusterLexKeys: string[] = [];

      for (const msgId of chunk.clusterMessageIds!) {
        const key = docKeyOf('message', msgId);
        const rank = lexRankByKey.get(key);
        if (
          rank === undefined ||
          absorbedLexKeys.has(key) ||
          vecByKey.has(key) ||
          nonClusterVecKeys.has(key) ||
          protectedLex.has(key)
        ) {
          continue;
        }
        freeClusterLexKeys.push(key);
        if (rank < bestRank) {
          bestRank = rank;
          bestId = msgId;
        }
      }

      if (bestId !== null) {
        targetId = bestId;
        const anchorKey = docKeyOf('message', bestId);
        for (const key of freeClusterLexKeys) {
          if (key !== anchorKey) absorbedLexKeys.add(key);
        }
      } else {
        // Fallback: выбираем исходный `sourceId`, если он не занят другим вектором (допускаем собственный `protectedLex`,
        // чтобы сообщение со совпадением во вложении не теряло `rankVec` своего текстового чанка), иначе первый свободный.
        const defaultKey = docKeyOf('message', chunk.sourceId);
        if (
          absorbedLexKeys.has(defaultKey) ||
          vecByKey.has(defaultKey) ||
          nonClusterVecKeys.has(defaultKey)
        ) {
          const freeFallback = chunk.clusterMessageIds!.find((id) => {
            const k = docKeyOf('message', id);
            return (
              !absorbedLexKeys.has(k) &&
              !vecByKey.has(k) &&
              !nonClusterVecKeys.has(k) &&
              !protectedLex.has(k)
            );
          });
          targetId = freeFallback ?? null;
        }
      }
    }

    if (targetId === null) continue;
    const effectiveKey = docKeyOf(chunk.sourceType, targetId);
    if (!vecByKey.has(effectiveKey)) {
      vecByKey.set(effectiveKey, chunk);
      remappedVecEntries.push({ sourceType: chunk.sourceType, sourceId: targetId, rankVec });
    }
  }

  const byKey = new Map<string, RrfFusedCandidate>();
  for (let i = 0; i < lexKeys.length; i++) {
    const entry = lexKeys[i]!;
    const key = docKeyOf(entry.sourceType, entry.sourceId);
    if (absorbedLexKeys.has(key) || byKey.has(key)) continue;
    const rank = i + 1;
    byKey.set(key, {
      key,
      sourceType: entry.sourceType,
      sourceId: entry.sourceId,
      rankLex: rank,
      rankVec: null,
      rrfScore: 1 / (SEMANTIC_RRF_K + rank),
    });
  }

  for (const entry of remappedVecEntries) {
    const key = docKeyOf(entry.sourceType, entry.sourceId);
    const vecContribution = 1 / (SEMANTIC_RRF_K + entry.rankVec);
    const prev = byKey.get(key);
    if (prev) {
      if (prev.rankVec === null) {
        prev.rankVec = entry.rankVec;
        prev.rrfScore += vecContribution;
      }
    } else {
      byKey.set(key, {
        key,
        sourceType: entry.sourceType,
        sourceId: entry.sourceId,
        rankLex: null,
        rankVec: entry.rankVec,
        rrfScore: vecContribution,
      });
    }
  }

  const fused = [...byKey.values()]
    .sort(
      (a, b) =>
        b.rrfScore - a.rrfScore ||
        compareCodePoint(a.sourceType, b.sourceType) ||
        compareCodePoint(a.sourceId, b.sourceId),
    )
    .slice(0, Math.max(0, topN));
  return { fused, vecByKey };
}
