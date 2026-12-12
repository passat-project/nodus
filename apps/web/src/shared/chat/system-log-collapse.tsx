import { useCallback, useEffect, useMemo, useState } from 'react';
import { isSystemActorMessage, type ChatMessage, type UserRef } from '@nodus/contracts';

import { localDayNumber } from '../lib/local-day.js';
import { useJumpStore } from './jump-store.js';
import { buildMessageRuns, type MessageRun } from './message-groups.js';

export { SystemLogCollapseRow } from './system-log-collapse-row.js';

/** Системные виды сообщений, которые могут сворачиваться в пачку при прочтении. */
const SYSTEM_LOG_KINDS = new Set([
  'system',
  'task_transition',
  'letter_transition',
  'task_action',
  'task_press',
  'step_message',
]);

/** Проверяет, относится ли сообщение по виду к системным логам (независимо от
 *  флагов удаления/закрепления — для отделения от обычных сообщений автора). */
export function isSystemLogKind(message: ChatMessage): boolean {
  return message.kind !== undefined && SYSTEM_LOG_KINDS.has(message.kind);
}

/** Проверяет, является ли сообщение сворачиваемым системным логом. */
export function isSystemLogMessage(message: ChatMessage): boolean {
  if (message.deletedAt || message.pinned) return false;
  return isSystemLogKind(message);
}

export type FeedRunSegment =
  | { kind: 'run'; run: MessageRun }
  | {
      kind: 'system_pack';
      packId: string;
      first: ChatMessage;
      last: ChatMessage;
      count: number;
      /** Уникальные авторы событий пачки в порядке появления — для стека аватарок в спойлере. */
      authors: UserRef[];
      /** Пачка охватывает несколько календарных дней (в свёрнутой строке показываем
       *  диапазон дат, а в раскрытых строках — компактную дату рядом со временем). */
      spansMultipleDays: boolean;
      collapsed: boolean;
      runs: MessageRun[];
      showCollapseButton: boolean;
    };

/**
 * Разбивает ленту на серии и пачки системных логов (#1458, #733):
 * подряд идущие системные логи (`≥ 2`, в том числе через границы календарных дней)
 * сворачиваются в одну компактную кнопку-спойлер, если:
 * - текущий пользователь (`meId`) уже написал своё обычное сообщение после пачки
 *   (персонально для него; для остальных пачка остаётся видимой до их реплики);
 * - либо вся пачка состоит из перенесённых исторических строк Bitrix24 (`legacy`)
 *   без границы непрочитанных внутри.
 * Стабильный ключ `syspack:${packId}` сохраняется в обоих состояниях, чтобы
 * окно ленты не перестраивало соседние блоки при раскрытии.
 */
export function buildSystemLogSegments(
  items: readonly ChatMessage[],
  opts: {
    meId?: string;
    firstUnreadId: string | null;
    expandedIds: ReadonlySet<string>;
    collapsedIds: ReadonlySet<string>;
    /** Цель активного прыжка (`useJumpStore`): если лежит внутри пачки, пачка
     *  раскрывается синхронно в том же рендере, чтобы `JumpResponder` нашёл строку. */
    jumpMessageId?: string | null;
  },
): FeedRunSegment[] {
  const { meId, firstUnreadId, expandedIds, collapsedIds, jumpMessageId = null } = opts;

  let lastMyIndex: number | null = null;
  if (meId) {
    for (let idx = 0; idx < items.length; idx += 1) {
      const m = items[idx]!;
      // Учитываем только живые обычные сообщения пользователя: закреплённый или
      // удалённый системный лог от `meId` не считается написанной им репликой.
      if (m.author.id === meId && !m.deletedAt && !isSystemLogKind(m)) {
        lastMyIndex = idx;
      }
    }
  }

  const segments: FeedRunSegment[] = [];
  let i = 0;
  let normalBuffer: ChatMessage[] = [];

  const flushNormal = () => {
    if (normalBuffer.length === 0) return;
    for (const run of buildMessageRuns(normalBuffer, meId)) {
      segments.push({ kind: 'run', run });
    }
    normalBuffer = [];
  };

  while (i < items.length) {
    const cur = items[i]!;
    if (!isSystemLogMessage(cur)) {
      normalBuffer.push(cur);
      i += 1;
      continue;
    }

    // Склеиваем подряд идущие системные логи даже через границы календарных дней (#733):
    // иначе серии переносов срока по 1 разу в день не сжимались бы в спойлер.
    let j = i + 1;
    while (j < items.length && isSystemLogMessage(items[j]!)) {
      j += 1;
    }

    const pack = items.slice(i, j);
    const first = pack[0]!;
    const last = pack[pack.length - 1]!;
    const packId = first.id;
    const isMigratedPack = pack.every(
      (m) =>
        m.kind === 'system' &&
        (!m.block || (m.block.kind === 'system' && m.block.event === 'legacy')),
    );
    const hasUnreadDivider = firstUnreadId !== null && pack.some((m) => m.id === firstUnreadId);
    const autoCollapsed =
      (lastMyIndex !== null && j - 1 < lastMyIndex) || (isMigratedPack && !hasUnreadDivider);

    // Если в пачке есть граница непрочитанных, а пользователь ещё не писал
    // после неё — оставляем обычным блоком (чтобы не прятать непрочитанное).
    if (pack.length < 2 || (hasUnreadDivider && !autoCollapsed)) {
      normalBuffer.push(...pack);
      i = j;
      continue;
    }

    flushNormal();

    const hasJumpTarget = jumpMessageId !== null && pack.some((m) => m.id === jumpMessageId);
    const collapsed =
      !hasJumpTarget && !expandedIds.has(packId) && (autoCollapsed || collapsedIds.has(packId));
    const seenAuthors = new Set<string>();
    const authors: UserRef[] = [];
    for (const m of pack) {
      // Чисто системные события (просрочка, Bitrix24 «Система Nodus») не попадают
      // в стек аватарок, чтобы не рисовать кружок «СН» на кнопке спойлера.
      if (isSystemActorMessage(m.kind, m.block, m.author.id)) continue;
      if (!seenAuthors.has(m.author.id)) {
        seenAuthors.add(m.author.id);
        authors.push(m.author);
      }
    }
    const spansMultipleDays =
      localDayNumber(new Date(first.createdAt)) !== localDayNumber(new Date(last.createdAt));
    segments.push({
      kind: 'system_pack',
      packId,
      first,
      last,
      count: pack.length,
      authors,
      spansMultipleDays,
      collapsed,
      runs: collapsed ? [] : buildMessageRuns(pack, meId),
      showCollapseButton: autoCollapsed || expandedIds.has(packId) || hasJumpTarget,
    });

    i = j;
  }

  flushNormal();
  return segments;
}

/** Хук состояния сворачивания пачек системных логов в текущей беседе. */
export function useSystemLogCollapse({
  conversationId,
  items,
  meId,
  firstUnreadId,
}: {
  conversationId: string;
  items: readonly ChatMessage[];
  meId?: string;
  firstUnreadId: string | null;
}) {
  const [expandedPacks, setExpandedPacks] = useState<Set<string>>(() => new Set());
  const [collapsedPacks, setCollapsedPacks] = useState<Set<string>>(() => new Set());
  const jumpTarget = useJumpStore((s) => s.target);
  const jumpMessageId =
    jumpTarget &&
    jumpTarget.conversationId === conversationId &&
    (jumpTarget.threadRootId ?? null) === null
      ? jumpTarget.messageId
      : null;

  useEffect(() => {
    setExpandedPacks(new Set());
    setCollapsedPacks(new Set());
  }, [conversationId]);

  const segments = useMemo(
    () =>
      buildSystemLogSegments(items, {
        meId,
        firstUnreadId,
        expandedIds: expandedPacks,
        collapsedIds: collapsedPacks,
        jumpMessageId,
      }),
    [items, meId, firstUnreadId, expandedPacks, collapsedPacks, jumpMessageId],
  );

  // Закрепляем раскрытие пачки в `expandedPacks`, когда к сообщению внутри неё
  // выполняется прыжок (`useJumpStore`): после `consume()` пачка остаётся открытой.
  useEffect(() => {
    if (!jumpMessageId) return;
    const hitPack = segments.find(
      (s) =>
        s.kind === 'system_pack' && s.runs.some((r) => r.items.some((m) => m.id === jumpMessageId)),
    );
    if (!hitPack || hitPack.kind !== 'system_pack') return;
    const packId = hitPack.packId;
    setExpandedPacks((prev) => (prev.has(packId) ? prev : new Set(prev).add(packId)));
    setCollapsedPacks((prev) => {
      if (!prev.has(packId)) return prev;
      const next = new Set(prev);
      next.delete(packId);
      return next;
    });
  }, [jumpMessageId, segments]);

  const toggleSystemPack = useCallback(
    (packId: string) => {
      const currentlyCollapsed = segments.some(
        (s) => s.kind === 'system_pack' && s.packId === packId && s.collapsed,
      );
      if (currentlyCollapsed) {
        setExpandedPacks((prev) => new Set(prev).add(packId));
        setCollapsedPacks((prev) => {
          if (!prev.has(packId)) return prev;
          const next = new Set(prev);
          next.delete(packId);
          return next;
        });
      } else {
        setCollapsedPacks((prev) => new Set(prev).add(packId));
        setExpandedPacks((prev) => {
          if (!prev.has(packId)) return prev;
          const next = new Set(prev);
          next.delete(packId);
          return next;
        });
      }
    },
    [segments],
  );

  return { segments, toggleSystemPack };
}
