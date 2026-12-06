import {
  CHAT_EPISODE_BUCKET_MS,
  CHAT_EPISODE_DEFAULT_GAP_MS,
  CHAT_EPISODE_SUB_BUCKET_MS,
  isChatEpisodeBoundary,
  type ChatEpisodeMessage,
  type ChatEpisodeScopeSnapshot,
} from '../../chat/chat-episode-reader.port.js';
import {
  CHUNK_OVERLAP_CHARS,
  CHUNK_SINGLE_MAX_CHARS,
  CHUNK_TARGET_CHARS,
  makePreparedSearchChunk,
  safeSlice,
  splitTextRecursively,
  type PreparedSearchChunk,
} from './search-chunker.js';

/**
 * Чистый детерминированный билдер векторных чанков чата через треды и временные эпизоды (#1269, ADR-0062).
 *
 * Инварианты:
 * - Конфиденциальные и удалённые беседы (ADR-0050) → всегда `[]`;
 * - Обычная лента (`threadRootId === null`) режется на эпизоды по `isChatEpisodeBoundary`
 *   (пауза `> 12 мин` или смена 1-часового UTC-бакета — границы инвариантны к началу окна);
 * - Эпизод или тред с суммарным полезным текстом `< 60` знаков (после сжатия пробелов) не векторизуется;
 * - Внутри эпизода/треда сообщения упаковываются в скользящие окна `≤ CHUNK_SINGLE_MAX_CHARS` (850 знаков)
 *   с перекрытием на 1 короткую реплику (≤ 260 знаков); одиночная гигантская реплика ограничена 40 чанками;
 * - Для треда: текст живого корня включается в начало 0-го окна для смысла, но `threadRootId` НЕ попадает
 *   в `clusterMessageIds` (исключает коллизию с основной лентой и поломку навигации в тред); якорь окна `k` =
 *   первый ответ окна (`anchorReplyId` для 0-го окна, если оно началось с корня);
 * - Каждый чанк несёт `conversationId` и `threadRootId` для обслуживания без `JOIN search_documents`.
 */

/** Пауза между соседними сообщениями, разрывающая эпизод основной ленты (12 минут). */
export const CHAT_EPISODE_GAP_MS = CHAT_EPISODE_DEFAULT_GAP_MS;
/** Минимальная длина полезного текста (без имён авторов и кратных пробелов) для векторизации. */
export const CHAT_EPISODE_MIN_CHARS = 60;
/** Максимальная длина реплики, переносимой в качестве 1-сообщения перекрытия в следующее окно. */
const MAX_OVERLAP_MESSAGE_CHARS = 260;
/** Максимальная длина подписи беседы в контекстной шапке чанка. */
const MAX_CONV_LABEL_CHARS = 84;
/** Максимальная длина контекстной выдержки корня треда, приклеиваемой к 0-му окну ответов (#1269). */
const MAX_THREAD_ROOT_CONTEXT_CHARS = 240;
/** Защитный потолок чанков на одно гигантское сообщение (напр. 32 КБ расшифровка голосового). */
const MAX_CHUNKS_PER_SINGLE_MESSAGE = 40;
/** Защитный потолок чанков на один эпизод или тред (не вытесняет свежие эпизоды хвоста). */
export const MAX_CHUNKS_PER_EPISODE = 200;

interface FormattedTurn {
  msg: ChatEpisodeMessage;
  line: string;
  usefulChars: number;
}

/** Безопасно обрезает строку до `max` знаков с многоточием без разрыва суррогатной пары UTF-16. */
function clipPrefixLabel(value: string, max: number): string {
  const clean = value.trim();
  return clean.length > max ? `${safeSlice(clean, max - 1).trimEnd()}…` : clean;
}

/** Формирует контекстную шапку чанка чата (`[Чат · ...]` или `[Тред · ...]`). */
function buildChatContextPrefix(scope: ChatEpisodeScopeSnapshot): string {
  const kind = scope.threadRootId ? 'Тред' : 'Чат';
  const label = clipPrefixLabel(scope.conversationLabel, MAX_CONV_LABEL_CHARS);
  return label ? `[${kind} · ${label}]` : `[${kind}]`;
}

/** Форматирует одно сообщение в строку диалога; `usefulChars` считается после сжатия пробелов. */
function formatTurn(msg: ChatEpisodeMessage): FormattedTurn {
  const primary = msg.primaryText.trim();
  const normalizedUseful = primary.replace(/\s+/g, ' ').trim();
  const filesPart =
    msg.attachmentNames.length > 0 ? `[файл: ${msg.attachmentNames.slice(0, 3).join(', ')}]` : '';
  const body = primary && filesPart ? `${primary} ${filesPart}` : primary || filesPart;
  const author = msg.authorName.trim();
  const line = author ? `${author}: ${body}` : body;
  return { msg, line, usefulChars: normalizedUseful.length };
}

/** Делит хронологический поток сообщений на детерминированные временные эпизоды (час или 10-мин подбакет). */
export function splitMessagesIntoEpisodes(
  messages: readonly ChatEpisodeMessage[],
  opts?: { gapMs?: number; bucketMs?: number; subBucketBeforeMs?: number },
): ChatEpisodeMessage[][] {
  if (messages.length === 0) return [];
  const gapMs = opts?.gapMs ?? CHAT_EPISODE_GAP_MS;
  const bucketMs = opts?.bucketMs ?? CHAT_EPISODE_BUCKET_MS;
  const subBucketBeforeMs = opts?.subBucketBeforeMs;

  const episodes: ChatEpisodeMessage[][] = [];
  let current: ChatEpisodeMessage[] = [messages[0]!];

  for (let i = 1; i < messages.length; i++) {
    const prev = messages[i - 1]!;
    const msg = messages[i]!;
    const pairBucketMs =
      subBucketBeforeMs !== undefined &&
      prev.createdAt.getTime() < subBucketBeforeMs &&
      msg.createdAt.getTime() < subBucketBeforeMs
        ? CHAT_EPISODE_SUB_BUCKET_MS
        : bucketMs;
    if (isChatEpisodeBoundary(prev.createdAt, msg.createdAt, gapMs, pairBucketMs)) {
      episodes.push(current);
      current = [msg];
    } else {
      current.push(msg);
    }
  }
  if (current.length > 0) episodes.push(current);
  return episodes;
}

/**
 * Упаковывает поток реплик в скользящие окна `≤ CHUNK_SINGLE_MAX_CHARS` с перекрытием
 * на 1 короткую реплику. Для 0-го окна треда резервирует бюджет `firstWindowMaxChars` под
 * контекстную выдержку корня (`rootSnippet`), чтобы итог не превышал `CHUNK_SINGLE_MAX_CHARS` (#1269).
 */
function packTurnsIntoWindows(
  turns: readonly FormattedTurn[],
  firstWindowMaxChars = CHUNK_SINGLE_MAX_CHARS,
): Array<{ anchorId: string; content: string; clusterMessageIds: string[] }> {
  const windows: Array<{ anchorId: string; content: string; clusterMessageIds: string[] }> = [];
  let idx = 0;
  let carryOverlap: FormattedTurn | null = null;

  while (idx < turns.length) {
    const windowMaxChars =
      windows.length === 0 ? Math.max(200, firstWindowMaxChars) : CHUNK_SINGLE_MAX_CHARS;
    const firstFresh = turns[idx]!;
    if (firstFresh.line.length > windowMaxChars) {
      const pieces = splitTextRecursively(
        firstFresh.line,
        windowMaxChars,
        Math.min(CHUNK_TARGET_CHARS, windowMaxChars),
        CHUNK_OVERLAP_CHARS,
      ).slice(0, MAX_CHUNKS_PER_SINGLE_MESSAGE);
      for (const piece of pieces) {
        windows.push({
          anchorId: firstFresh.msg.id,
          content: piece,
          clusterMessageIds: [firstFresh.msg.id],
        });
      }
      carryOverlap = null;
      idx += 1;
      continue;
    }

    const windowTurns: FormattedTurn[] = [];
    let currentLen = 0;
    if (
      carryOverlap &&
      carryOverlap.line.length <= MAX_OVERLAP_MESSAGE_CHARS &&
      carryOverlap.line.length + 1 + firstFresh.line.length <= windowMaxChars
    ) {
      windowTurns.push(carryOverlap);
      currentLen = carryOverlap.line.length;
    }

    let freshAdded = 0;
    while (idx < turns.length) {
      const candidate = turns[idx]!;
      const addition = (windowTurns.length > 0 ? 1 : 0) + candidate.line.length;
      if (freshAdded > 0 && currentLen + addition > windowMaxChars) break;
      windowTurns.push(candidate);
      currentLen += addition;
      freshAdded += 1;
      idx += 1;
    }

    const clusterIds = [...new Set(windowTurns.map((t) => t.msg.id))];
    windows.push({
      anchorId: firstFresh.msg.id,
      content: windowTurns.map((t) => t.line).join('\n'),
      clusterMessageIds: clusterIds,
    });

    const lastTurn = windowTurns[windowTurns.length - 1]!;
    carryOverlap = lastTurn.line.length <= MAX_OVERLAP_MESSAGE_CHARS ? lastTurn : null;
  }

  return windows;
}

/**
 * Строит детерминированный набор векторных чанков для треда или окна основной ленты беседы (#1269).
 * Гарантирует уникальность `(sourceId, chunkIndex)` и отсутствие векторов для конфиденциальных бесед (ADR-0050).
 */
export function buildChatEpisodeChunks(scope: ChatEpisodeScopeSnapshot): PreparedSearchChunk[] {
  if (scope.confidential || scope.deleted || scope.messages.length === 0) return [];
  const contextPrefix = buildChatContextPrefix(scope);
  const bucketMs = scope.splitBySubBucket ? CHAT_EPISODE_SUB_BUCKET_MS : CHAT_EPISODE_BUCKET_MS;

  if (scope.threadRootId !== null) {
    // Короткая выдержка живого корня (≤ 240 знаков) добавляется только в 0-е окно полного треда
    // либо при точечной пересборке первого эпизода длинного треда (`isThreadHead === true`, #1269).
    const allowRootSnippet =
      (!scope.truncated || scope.isThreadHead === true) && scope.threadRootMessage !== null;
    const rootSnippet = allowRootSnippet
      ? clipPrefixLabel(formatTurn(scope.threadRootMessage!).line, MAX_THREAD_ROOT_CONTEXT_CHARS)
      : '';
    const firstWindowMaxChars = rootSnippet
      ? CHUNK_SINGLE_MAX_CHARS - rootSnippet.length - 1
      : CHUNK_SINGLE_MAX_CHARS;

    // Разбиваем ответы треда по тем же границам `isChatEpisodeBoundary`, единому поэпизодному порогу шума
    // `< 60` знаков и поэпизодному потолку `MAX_CHUNKS_PER_EPISODE`, что и в основной ленте (#1269).
    const threadEpisodes = splitMessagesIntoEpisodes(scope.messages, {
      bucketMs,
      subBucketBeforeMs: scope.subBucketBeforeMs,
    });
    const windows: Array<{
      anchorId: string;
      content: string;
      clusterMessageIds: string[];
      includeRoot: boolean;
    }> = [];
    for (let epIdx = 0; epIdx < threadEpisodes.length; epIdx++) {
      const epTurns = threadEpisodes[epIdx]!.map(formatTurn);
      const epUsefulChars = epTurns.reduce((sum, turn) => sum + turn.usefulChars, 0);
      if (epUsefulChars < CHAT_EPISODE_MIN_CHARS) continue;
      // Контекст корня крепится строго к 0-му хронологическому эпизоду (`epIdx === 0`), синхронно с `fetchThreadHeadSelection` (#1269).
      const isHeadEp = epIdx === 0;
      const maxFirst = isHeadEp ? firstWindowMaxChars : CHUNK_SINGLE_MAX_CHARS;
      const epAll = packTurnsIntoWindows(epTurns, maxFirst);
      const trimmedEp = epAll.length > MAX_CHUNKS_PER_EPISODE;
      const epWindows = trimmedEp ? epAll.slice(-MAX_CHUNKS_PER_EPISODE) : epAll;
      for (let wIdx = 0; wIdx < epWindows.length; wIdx++) {
        windows.push({
          ...epWindows[wIdx]!,
          includeRoot: isHeadEp && wIdx === 0 && !trimmedEp && rootSnippet.length > 0,
        });
      }
    }
    if (windows.length === 0) return [];

    const nextIndexByAnchor = new Map<string, number>();
    return windows.map((win) => {
      const sourceId = win.anchorId;
      const chunkIndex = nextIndexByAnchor.get(sourceId) ?? 0;
      nextIndexByAnchor.set(sourceId, chunkIndex + 1);
      const content = win.includeRoot ? `${rootSnippet}\n${win.content}` : win.content;
      return makePreparedSearchChunk({
        sourceType: 'message',
        sourceId,
        fileId: null,
        chunkIndex,
        page: null,
        headingSlug: null,
        headingPath: null,
        contextPrefix,
        content,
        clusterMessageIds: win.clusterMessageIds,
        conversationId: scope.conversationId,
        threadRootId: scope.threadRootId,
        hasRootContext: win.includeRoot,
      });
    });
  }

  const episodes = splitMessagesIntoEpisodes(scope.messages, {
    bucketMs,
    subBucketBeforeMs: scope.subBucketBeforeMs,
  });
  const chunks: PreparedSearchChunk[] = [];
  const nextIndexByAnchor = new Map<string, number>();

  for (const episode of episodes) {
    const turns = episode.map(formatTurn);
    const usefulChars = turns.reduce((sum, turn) => sum + turn.usefulChars, 0);
    if (usefulChars < CHAT_EPISODE_MIN_CHARS) continue;

    const allWindows = packTurnsIntoWindows(turns);
    const windows =
      allWindows.length > MAX_CHUNKS_PER_EPISODE
        ? allWindows.slice(-MAX_CHUNKS_PER_EPISODE)
        : allWindows;
    for (const win of windows) {
      const chunkIndex = nextIndexByAnchor.get(win.anchorId) ?? 0;
      nextIndexByAnchor.set(win.anchorId, chunkIndex + 1);
      chunks.push(
        makePreparedSearchChunk({
          sourceType: 'message',
          sourceId: win.anchorId,
          fileId: null,
          chunkIndex,
          page: null,
          headingSlug: null,
          headingPath: null,
          contextPrefix,
          content: win.content,
          clusterMessageIds: win.clusterMessageIds,
          conversationId: scope.conversationId,
          threadRootId: null,
        }),
      );
    }
  }

  return chunks;
}
