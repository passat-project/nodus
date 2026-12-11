import { ArrowLeft, Eye, EyeOff, Folder, X } from 'lucide-react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ui, type ConversationListItem, type ProjectNodeChatRef } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Empty, EmptyDescription, EmptyTitle } from '@nodus/ui/components/empty';
import { cn } from '@nodus/ui/lib/utils';
import { toast } from 'sonner';

import { useProjectStructure } from '../../../../shared/api/project-structure.js';
import {
  isSideBySide,
  MIN_THREAD_W,
  THREAD_DEFAULT_W,
  THREAD_MAX_W,
  threadMaxW,
  threadWidth,
} from '../../../../shared/chat/channel-layout.js';
import { ChatComposer } from '../../../../shared/chat/chat-composer.js';
import { ConversationPane } from '../../../../shared/chat/conversation-pane.js';
import {
  useFollowConversation,
  useProjectNodeConversation,
  useProjectNodesSummary,
  useSendFirstNodeMessage,
} from '../../../../shared/chat/project-space-queries.js';
import { hasOpenPopperLayer } from '../../../../shared/lib/overlay-layers.js';
import { NodeKindTile } from '../../../../shared/ui/node-kind-icon.js';
import {
  DRAWER_WIDTH_TRANSITION,
  usePresenceValue,
} from '../../../../shared/ui/panel/drawer-motion.js';
import { usePaneWidth } from '../../../../shared/ui/use-pane-width.js';
import { ProjectFolderChatTree } from './project-folder-chat-tree.js';

/** Панель пустой папки: подсказка + композер для ленивого создания `project_node` при 1-м сообщении. */
function LazyFolderChatPane({ projectId, node }: { projectId: string; node: ProjectNodeChatRef }) {
  const sendFirst = useSendFirstNodeMessage(projectId, node.id);

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col bg-chat-zone chat-wallpaper">
      <div className="flex flex-1 items-center justify-center p-6">
        <Empty>
          <Folder className="mb-2 size-6 text-muted-foreground" strokeWidth={1.75} />
          <EmptyTitle>{ui.chat.projectSpace.folderEmptyTitle}</EmptyTitle>
          <EmptyDescription>{ui.chat.projectSpace.folderEmptyHint}</EmptyDescription>
        </Empty>
      </div>
      <ChatComposer
        key={`lazy-node:${projectId}:${node.id}`}
        placeholder={ui.chat.projectSpace.folderMessagePlaceholder}
        focusId={`lazy-node:${node.id}`}
        projectId={projectId}
        attachmentsEnabled={false}
        stickersEnabled={false}
        pollEnabled={false}
        urgentEnabled={false}
        onSubmit={(payload) => {
          const text = payload.text.trim();
          if (!text) return;
          sendFirst.mutate(
            { text, textFormat: payload.textFormat },
            { onError: () => toast.error(ui.common.sendError) },
          );
        }}
      />
    </div>
  );
}

/**
 * Вкладка «Папки» пространства проекта (#456, В3):
 * единая со «Лентой» и «Каналом» механика выдвижной правой панели — полоса
 * вкладок `header` (`h-10`) сжимается в левой колонке вместе с деревом папок,
 * а шапка выбранной папки (`h-10`) с кнопкой «Следить» и крестиком `X` стоит
 * на одной горизонтальной линии с `CardTabStrip`.
 */
export function ProjectFoldersTab({
  projectId,
  header,
  targetNodeId,
  onActiveConversationChange,
  onActiveNodeChange,
}: {
  projectId: string;
  /** Верхняя полоса вкладок (`CardTabStrip h-10`) внутри левой колонки. */
  header?: ReactNode;
  /** Целевая папка внешней навигации (прыжок из поиска/обратных ссылок, Р11 #1395). */
  targetNodeId?: string | null;
  onActiveConversationChange?: (conversation: ConversationListItem | null) => void;
  /** Колбэк активного идентификатора папки (работает и для пустой папки без `conversationId`). */
  onActiveNodeChange?: (nodeId: string | null) => void;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const paneRef = useRef<HTMLDivElement>(null);
  const [containerW, setContainerW] = useState(0);
  const [measured, setMeasured] = useState(false);
  const [containerMoving, setContainerMoving] = useState(false);
  const settleTimer = useRef(0);

  useLayoutEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const onResize = () => {
      setContainerW(el.clientWidth);
      setMeasured(true);
      setContainerMoving(true);
      window.clearTimeout(settleTimer.current);
      settleTimer.current = window.setTimeout(() => setContainerMoving(false), 150);
    };
    onResize();
    const ro = new ResizeObserver(onResize);
    ro.observe(el);
    return () => {
      ro.disconnect();
      window.clearTimeout(settleTimer.current);
    };
  }, []);

  const maxW = containerW ? threadMaxW(containerW) : THREAD_MAX_W;
  const { width, onDividerDown, dragging } = usePaneWidth({
    storeKey: 'nodus-thread-w-v2',
    defaultW: THREAD_DEFAULT_W,
    minW: MIN_THREAD_W,
    maxW,
    paneRef,
  });

  const structure = useProjectStructure(projectId);
  const summaryQuery = useProjectNodesSummary(projectId);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(targetNodeId ?? null);

  // Внешняя навигация в конкретную папку (Р11 #1395): синхронизируем только при смене `targetNodeId`.
  const appliedTargetNodeRef = useRef<string | null>(targetNodeId ?? null);
  useEffect(() => {
    if (!targetNodeId || appliedTargetNodeRef.current === targetNodeId) return;
    appliedTargetNodeRef.current = targetNodeId;
    setSelectedNodeId(targetNodeId);
  }, [targetNodeId]);

  const summaryByNodeId = useMemo(
    () => new Map((summaryQuery.data?.items ?? []).map((item) => [item.nodeId, item])),
    [summaryQuery.data],
  );

  const nodes = useMemo(() => structure.data?.nodes ?? [], [structure.data?.nodes]);
  const kinds = useMemo(() => structure.data?.kinds ?? [], [structure.data?.kinds]);

  const activeNode = useMemo(
    () => (selectedNodeId ? (nodes.find((n) => n.id === selectedNodeId) ?? null) : null),
    [nodes, selectedNodeId],
  );

  const open = activeNode !== null;
  const side = open && isSideBySide(containerW);
  const effW = threadWidth(width, containerW || THREAD_MAX_W);
  const shownNode = usePresenceValue(side ? activeNode : null);
  const displayedNode = side ? shownNode : activeNode;

  const nodeChatQuery = useProjectNodeConversation(projectId, displayedNode?.id ?? null);
  const conversation = nodeChatQuery.data?.conversation ?? null;
  const nodeRef = nodeChatQuery.data?.node ?? null;
  const followMutation = useFollowConversation(projectId);

  useEffect(() => {
    onActiveConversationChange?.(open ? conversation : null);
  }, [conversation, onActiveConversationChange, open]);

  useEffect(() => {
    onActiveNodeChange?.(selectedNodeId);
  }, [onActiveNodeChange, selectedNodeId]);

  useEffect(() => {
    if (!activeNode) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || hasOpenPopperLayer()) return;
      const dialogs = document.querySelectorAll('[role="dialog"]');
      if (dialogs.length > 0) {
        const top = dialogs[dialogs.length - 1];
        const mine = containerRef.current?.closest('[role="dialog"]') ?? null;
        if (top !== mine) return;
      }
      e.preventDefault();
      setSelectedNodeId(null);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [activeNode]);

  const drillOpen = open && measured && !side;

  function renderFolderDiscussion(node: (typeof nodes)[number], drill: boolean) {
    const kind = kinds.find((k) => k.id === node.kindId);
    const title = node.displayTitle ?? node.name;
    const isFollowing = conversation?.following ?? false;

    return (
      <div className="flex h-full min-h-0 flex-1 flex-col bg-card">
        <div className="flex h-10 shrink-0 items-center gap-2 border-b border-border bg-card px-3">
          {drill ? (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              onClick={() => setSelectedNodeId(null)}
              aria-label={ui.common.back}
              className="shrink-0"
            >
              <ArrowLeft className="size-4" strokeWidth={1.75} />
            </Button>
          ) : null}
          {kind ? (
            <NodeKindTile icon={kind.icon} color={kind.color} className="size-5 shrink-0 rounded" />
          ) : null}
          {node.code && !title.startsWith(node.code) ? (
            <span className="shrink-0 font-mono text-label-sm text-muted-foreground tabular-nums">
              {node.code}
            </span>
          ) : null}
          <span
            className="min-w-0 flex-1 truncate text-sm font-medium text-foreground"
            title={title}
          >
            {title}
          </span>
          {conversation ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={followMutation.isPending}
              aria-label={isFollowing ? ui.chat.unwatchThread : ui.chat.watchThread}
              title={
                isFollowing
                  ? ui.chat.projectSpace.unfollowFolderHint
                  : ui.chat.projectSpace.followFolderHint
              }
              onClick={() =>
                followMutation.mutate(
                  { conversationId: conversation.id, following: !isFollowing },
                  { onError: () => toast.error(ui.common.saveError) },
                )
              }
              className="shrink-0 text-xs text-muted-foreground"
            >
              {isFollowing ? (
                <EyeOff className="size-4" strokeWidth={1.75} />
              ) : (
                <Eye className="size-4" strokeWidth={1.75} />
              )}
              {isFollowing ? ui.chat.unwatchThread : ui.chat.watchThread}
            </Button>
          ) : null}
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            onClick={() => setSelectedNodeId(null)}
            aria-label={ui.common.close}
            className="shrink-0 text-muted-foreground"
          >
            <X className="size-4" strokeWidth={1.75} />
          </Button>
        </div>

        {conversation ? (
          <div className="flex min-h-0 flex-1">
            <ConversationPane
              conversationId={conversation.id}
              conversation={conversation}
              showAuthor
              composerPlaceholder={ui.chat.projectSpace.folderMessagePlaceholder}
            />
          </div>
        ) : nodeRef ? (
          <LazyFolderChatPane projectId={projectId} node={nodeRef} />
        ) : null}
      </div>
    );
  }

  return (
    <div ref={containerRef} className="relative flex h-full min-h-0 min-w-0 flex-1 overflow-hidden">
      <div className={cn('flex min-h-0 min-w-0 flex-1 flex-col bg-card', drillOpen && 'hidden')}>
        {header}
        <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
          {structure.isLoading ? (
            <div className="flex flex-col gap-1.5 p-2">
              {Array.from({ length: 6 }).map((_, i) => (
                <div key={i} className="h-8 animate-pulse rounded-lg bg-muted/40" />
              ))}
            </div>
          ) : (
            <ProjectFolderChatTree
              nodes={nodes}
              kinds={kinds}
              summaryByNodeId={summaryByNodeId}
              selectedNodeId={activeNode?.id ?? null}
              onSelectNode={setSelectedNodeId}
            />
          )}
        </div>
      </div>

      {drillOpen && activeNode ? (
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          {header}
          <div className="flex min-h-0 min-w-0 flex-1 flex-col">
            {renderFolderDiscussion(activeNode, true)}
          </div>
        </div>
      ) : null}

      <div
        className={cn('relative w-px shrink-0 bg-border transition-opacity', !side && 'opacity-0')}
      >
        {side ? (
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label={ui.common.resizePanel}
            title={ui.common.resizePanel}
            onPointerDown={onDividerDown}
            className="absolute inset-y-0 left-0 z-10 w-3 cursor-col-resize"
          />
        ) : null}
      </div>

      <div
        ref={paneRef}
        aria-hidden={!side}
        inert={!side}
        style={{ width: side ? effW : 0 }}
        className={cn(
          'relative flex h-full shrink-0 overflow-hidden',
          !dragging && !containerMoving && DRAWER_WIDTH_TRANSITION,
        )}
      >
        {measured && shownNode ? (
          <div
            style={{ width: dragging ? '100%' : effW }}
            className="flex h-full shrink-0 flex-col"
          >
            {renderFolderDiscussion(shownNode, false)}
          </div>
        ) : null}
      </div>
    </div>
  );
}
