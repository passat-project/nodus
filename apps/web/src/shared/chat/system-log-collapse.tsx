import { useCallback, useEffect, useMemo, useState } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import type { ChatMessage, UserRef } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

import { plural } from '../lib/format.js';
import { localDayNumber } from '../lib/local-day.js';
import { PersonAvatar } from '../ui/person-avatar.js';
import { useJumpStore } from './jump-store.js';
import { buildMessageRuns, type MessageRun } from './message-groups.js';

/** Системные виды сообщений, которые могут сворачиваться в пачку при прочтении. */
const SYSTEM_LOG_KINDS = new Set([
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
      collapsed: boolean;
      runs: MessageRun[];
      showCollapseButton: boolean;
    };

/**
 * Разбивает ленту на серии и пачки системных логов:
 * если подряд идёт ≥ 2 системных логов одного дня и после них текущий
 * пользователь уже написал своё сообщение — пачка сворачивается по умолчанию
 * в одну компактную кнопку-спойлер (персонально для текущего пользователя).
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

    const day = localDayNumber(new Date(cur.createdAt));
    let j = i + 1;
    while (j < items.length) {
      const next = items[j]!;
      if (!isSystemLogMessage(next)) break;
      if (localDayNumber(new Date(next.createdAt)) !== day) break;
      j += 1;
    }

    const pack = items.slice(i, j);
    const first = pack[0]!;
    const last = pack[pack.length - 1]!;
    const packId = first.id;
    const autoCollapsed = lastMyIndex !== null && j - 1 < lastMyIndex;
    const hasUnreadDivider = firstUnreadId !== null && pack.some((m) => m.id === firstUnreadId);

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
      if (!seenAuthors.has(m.author.id)) {
        seenAuthors.add(m.author.id);
        authors.push(m.author);
      }
    }
    segments.push({
      kind: 'system_pack',
      packId,
      first,
      last,
      count: pack.length,
      authors,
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

const MAX_STACK_AVATARS = 4;

/** Компактная кнопка-спойлер для пачки прочитанных системных логов: стоит
 *  всегда под пачкой и раскрывает историю вверх, чтобы курсор оставался на месте. */
export function SystemLogCollapseRow({
  count,
  authors,
  collapsed,
  onToggle,
}: {
  count: number;
  authors: readonly UserRef[];
  collapsed: boolean;
  onToggle: () => void;
}) {
  const eventsWord = plural(count, ui.chat.transitionBlock.systemCollapse.events);
  const label = collapsed
    ? `${count} ${eventsWord}`
    : `${ui.chat.transitionBlock.systemCollapse.collapse} (${count} ${eventsWord})`;

  return (
    <div className="flex w-full min-w-0 py-0.5 pl-10">
      <button
        type="button"
        onClick={onToggle}
        className="flex min-w-0 flex-1 cursor-pointer items-center justify-between gap-2 rounded-md border border-border/70 bg-muted/25 px-2.5 py-1 text-left text-xs text-muted-foreground transition-colors hover:bg-muted/45 hover:text-foreground"
      >
        <span className="flex min-w-0 items-center gap-1.5">
          {collapsed ? (
            <ChevronRight className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden />
          ) : (
            <ChevronDown className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden />
          )}
          <span className="font-medium">{label}</span>
        </span>
        {collapsed && authors.length > 0 ? (
          <span className="flex shrink-0 items-center -space-x-1.5">
            {authors.slice(0, MAX_STACK_AVATARS).map((author) => (
              <PersonAvatar
                key={author.id}
                name={author.displayName}
                avatarUrl={author.avatarUrl}
                className="size-4 ring-1 ring-card"
                fallbackClass="text-[9px]"
              />
            ))}
            {authors.length > MAX_STACK_AVATARS ? (
              <span className="ml-2 font-mono text-[10px] text-muted-foreground tabular-nums">
                +{authors.length - MAX_STACK_AVATARS}
              </span>
            ) : null}
          </span>
        ) : null}
      </button>
    </div>
  );
}
