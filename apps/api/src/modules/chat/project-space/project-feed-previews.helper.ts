import { Prisma } from '../../../generated/prisma/client.js';
import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type { FeedPreviewSqlRow, ProjectFeedCandidateRow } from './project-feed.repository.js';

/** Минимальный клиент Prisma для сырых SELECT-запросов превью «Ленты». */
type RawSqlClient = Pick<TransactionClient, '$queryRaw'>;

/**
 * Батч-загрузка превью-сообщений (≤ 2 в порядке `ASC`), первых вложений и
 * до 3 уникальных последних авторов карточек «Ленты» проекта (#456, I5).
 */
export async function loadProjectFeedPreviewsAndAuthors(
  prisma: RawSqlClient,
  candidates: readonly ProjectFeedCandidateRow[],
): Promise<{
  previewsByCard: Map<string, FeedPreviewSqlRow[]>;
  authorsByCard: Map<string, string[]>;
}> {
  const channelRootIds = candidates
    .filter((c) => c.kind === 'channel_post' && c.rootMessageId)
    .map((c) => c.rootMessageId!);
  const branchConvIds = candidates
    .filter((c) => c.kind !== 'channel_post')
    .map((c) => c.conversationId);

  const [channelMsgs, branchMsgs, channelAuthors, branchAuthors] = await Promise.all([
    loadChannelPostPreviews(prisma, channelRootIds),
    loadBranchPreviews(prisma, branchConvIds),
    loadChannelAuthors(prisma, channelRootIds),
    loadBranchAuthors(prisma, branchConvIds),
  ]);

  const allMsgs = [...channelMsgs, ...branchMsgs];
  const attByMsg = await loadFirstAttachments(
    prisma,
    allMsgs.map((m) => m.id),
  );
  const previewsByCard = new Map<string, FeedPreviewSqlRow[]>();
  for (const m of allMsgs) {
    const att = attByMsg.get(m.id);
    const list = previewsByCard.get(m.cardId) ?? [];
    list.push({ ...m, hasAttachments: att !== undefined, attachmentKind: att ?? null });
    previewsByCard.set(m.cardId, list);
  }
  for (const list of previewsByCard.values()) list.sort((a, b) => a.seq - b.seq);

  const authorsByCard = new Map<string, string[]>();
  for (const [k, v] of channelAuthors) authorsByCard.set(k, v);
  for (const [k, v] of branchAuthors) authorsByCard.set(k, v);
  return { previewsByCard, authorsByCard };
}

type RawPreviewRow = Omit<FeedPreviewSqlRow, 'attachmentKind' | 'hasAttachments'>;

async function loadChannelPostPreviews(
  prisma: RawSqlClient,
  rootIds: readonly string[],
): Promise<RawPreviewRow[]> {
  if (rootIds.length === 0) return [];
  const rows = await prisma.$queryRaw<
    Array<{
      card_id: string;
      id: string;
      seq: bigint;
      author_id: string;
      text: string;
      kind: string;
      urgent: boolean;
      created_at: Date;
    }>
  >(Prisma.sql`
    SELECT m.id AS card_id, m.id, m.seq, m.author_id, m.text, m.kind, m.urgent, m.created_at
    FROM messages m
    WHERE m.id = ANY(${[...rootIds]}::uuid[])
    UNION ALL
    SELECT * FROM (
      SELECT DISTINCT ON (r.thread_root_id)
        r.thread_root_id AS card_id, r.id, r.seq, r.author_id, r.text, r.kind, r.urgent, r.created_at
      FROM messages r
      WHERE r.thread_root_id = ANY(${[...rootIds]}::uuid[])
        AND r.deleted_at IS NULL
        AND NOT r.obliterated
      ORDER BY r.thread_root_id, r.seq DESC
    ) last_replies
  `);
  return rows.map((r) => ({
    cardId: r.card_id,
    id: r.id,
    seq: Number(r.seq),
    authorId: r.author_id,
    text: r.text,
    kind: r.kind,
    urgent: r.urgent,
    createdAt: r.created_at,
  }));
}

async function loadBranchPreviews(
  prisma: RawSqlClient,
  convIds: readonly string[],
): Promise<RawPreviewRow[]> {
  if (convIds.length === 0) return [];
  const rows = await prisma.$queryRaw<
    Array<{
      card_id: string;
      id: string;
      seq: bigint;
      author_id: string;
      text: string;
      kind: string;
      urgent: boolean;
      created_at: Date;
    }>
  >(Prisma.sql`
    SELECT card_id, id, seq, author_id, text, kind, urgent, created_at
    FROM (
      SELECT
        m.conversation_id AS card_id,
        m.id, m.seq, m.author_id, m.text, m.kind, m.urgent, m.created_at,
        ROW_NUMBER() OVER (PARTITION BY m.conversation_id ORDER BY m.seq DESC) AS rn
      FROM messages m
      WHERE m.conversation_id = ANY(${[...convIds]}::uuid[])
        AND m.kind IN ('text', 'poll')
        AND m.deleted_at IS NULL
        AND NOT m.obliterated
    ) ranked
    WHERE rn <= 2
  `);
  return rows.map((r) => ({
    cardId: r.card_id,
    id: r.id,
    seq: Number(r.seq),
    authorId: r.author_id,
    text: r.text,
    kind: r.kind,
    urgent: r.urgent,
    createdAt: r.created_at,
  }));
}

async function loadChannelAuthors(
  prisma: RawSqlClient,
  rootIds: readonly string[],
): Promise<Map<string, string[]>> {
  if (rootIds.length === 0) return new Map();
  const rows = await prisma.$queryRaw<Array<{ card_id: string; author_id: string }>>(Prisma.sql`
    SELECT card_id, author_id
    FROM (
      SELECT
        COALESCE(m.thread_root_id, m.id) AS card_id,
        m.author_id,
        ROW_NUMBER() OVER (PARTITION BY COALESCE(m.thread_root_id, m.id) ORDER BY MAX(m.seq) DESC) AS rn
      FROM messages m
      WHERE (m.id = ANY(${[...rootIds]}::uuid[]) OR m.thread_root_id = ANY(${[...rootIds]}::uuid[]))
        AND m.deleted_at IS NULL
        AND NOT m.obliterated
      GROUP BY COALESCE(m.thread_root_id, m.id), m.author_id
    ) ranked
    WHERE rn <= 3
    ORDER BY card_id, rn ASC
  `);
  return groupAuthors(rows);
}

async function loadBranchAuthors(
  prisma: RawSqlClient,
  convIds: readonly string[],
): Promise<Map<string, string[]>> {
  if (convIds.length === 0) return new Map();
  const rows = await prisma.$queryRaw<Array<{ card_id: string; author_id: string }>>(Prisma.sql`
    SELECT card_id, author_id
    FROM (
      SELECT
        m.conversation_id AS card_id,
        m.author_id,
        ROW_NUMBER() OVER (PARTITION BY m.conversation_id ORDER BY MAX(m.seq) DESC) AS rn
      FROM messages m
      WHERE m.conversation_id = ANY(${[...convIds]}::uuid[])
        AND m.kind IN ('text', 'poll')
        AND m.deleted_at IS NULL
        AND NOT m.obliterated
      GROUP BY m.conversation_id, m.author_id
    ) ranked
    WHERE rn <= 3
    ORDER BY card_id, rn ASC
  `);
  return groupAuthors(rows);
}

async function loadFirstAttachments(
  prisma: RawSqlClient,
  messageIds: readonly string[],
): Promise<Map<string, 'image' | 'video' | 'voice' | 'file' | 'sticker'>> {
  if (messageIds.length === 0) return new Map();
  const rows = await prisma.$queryRaw<
    Array<{ message_id: string; kind: 'image' | 'video' | 'voice' | 'file' | 'sticker' }>
  >(Prisma.sql`
    SELECT DISTINCT ON (message_id) message_id, kind
    FROM message_attachments
    WHERE message_id = ANY(${[...messageIds]}::uuid[])
    ORDER BY message_id, sort_order ASC, id ASC
  `);
  return new Map(rows.map((r) => [r.message_id, r.kind]));
}

function groupAuthors(
  rows: readonly { card_id: string; author_id: string }[],
): Map<string, string[]> {
  const map = new Map<string, string[]>();
  for (const r of rows) {
    const list = map.get(r.card_id) ?? [];
    list.push(r.author_id);
    map.set(r.card_id, list);
  }
  return map;
}
