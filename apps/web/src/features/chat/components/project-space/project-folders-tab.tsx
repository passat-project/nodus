import { Eye, EyeOff, Folder } from 'lucide-react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ui, type ConversationListItem, type ProjectNodeChatRef } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Empty, EmptyDescription, EmptyTitle } from '@nodus/ui/components/empty';
import { toast } from 'sonner';

import { useProjectStructure } from '../../../../shared/api/project-structure.js';
import { ChatComposer } from '../../../../shared/chat/chat-composer.js';
import { ConversationPane } from '../../../../shared/chat/conversation-pane.js';
import {
  useFollowConversation,
  useProjectNodeConversation,
  useProjectNodesSummary,
  useSendFirstNodeMessage,
} from '../../../../shared/chat/project-space-queries.js';
import { NodeKindTile } from '../../../../shared/ui/node-kind-icon.js';
import { usePaneWidth } from '../../../../shared/ui/use-pane-width.js';
import { ProjectFolderChatTree } from './project-folder-chat-tree.js';

/** Границы ширины дерева папок слева во вкладке «Папки» (справа оставляем минимум 320px под чат). */
const FOLDERS_TREE_DEFAULT_W = 288;
const FOLDERS_TREE_MIN_W = 200;
const FOLDERS_TREE_MAX_W = 520;
const FOLDERS_CHAT_MIN_W = 320;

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
 * слева компактное дерево всей структуры проекта с перетягиваемой перегородкой
 * (память `nodus-project-folders-w-v1`), справа чат выбранной папки (живой
 * `ConversationPane` с кнопкой «Следить» либо `LazyFolderChatPane`).
 */
export function ProjectFoldersTab({
  projectId,
  onActiveConversationChange,
}: {
  projectId: string;
  onActiveConversationChange?: (conversation: ConversationListItem | null) => void;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const treePaneRef = useRef<HTMLDivElement>(null);
  const [containerW, setContainerW] = useState(0);

  useLayoutEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const onResize = () => setContainerW(el.clientWidth);
    onResize();
    const ro = new ResizeObserver(onResize);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const maxTreeW =
    containerW > 0
      ? Math.max(FOLDERS_TREE_MIN_W, Math.min(FOLDERS_TREE_MAX_W, containerW - FOLDERS_CHAT_MIN_W))
      : FOLDERS_TREE_MAX_W;
  const { width: treeWidth, onDividerDown } = usePaneWidth({
    storeKey: 'nodus-project-folders-w-v1',
    defaultW: FOLDERS_TREE_DEFAULT_W,
    minW: FOLDERS_TREE_MIN_W,
    maxW: maxTreeW,
    paneRef: treePaneRef,
    edge: 'right',
  });

  const structure = useProjectStructure(projectId);
  const summaryQuery = useProjectNodesSummary(projectId);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);

  const summaryByNodeId = useMemo(
    () => new Map((summaryQuery.data?.items ?? []).map((item) => [item.nodeId, item])),
    [summaryQuery.data],
  );

  const nodes = useMemo(() => structure.data?.nodes ?? [], [structure.data?.nodes]);
  const kinds = useMemo(() => structure.data?.kinds ?? [], [structure.data?.kinds]);

  // По умолчанию выбираем первую живую папку проекта (либо первую корневую).
  const effectiveNodeId = useMemo(() => {
    if (selectedNodeId && nodes.some((n) => n.id === selectedNodeId)) return selectedNodeId;
    const firstLive = nodes.find((n) => summaryByNodeId.has(n.id));
    return firstLive?.id ?? nodes[0]?.id ?? null;
  }, [nodes, selectedNodeId, summaryByNodeId]);

  const nodeChatQuery = useProjectNodeConversation(projectId, effectiveNodeId);
  const conversation = nodeChatQuery.data?.conversation ?? null;
  const nodeRef = nodeChatQuery.data?.node ?? null;
  const followMutation = useFollowConversation(projectId);

  useEffect(() => {
    onActiveConversationChange?.(conversation);
  }, [conversation, onActiveConversationChange]);

  const selectedNode = nodes.find((n) => n.id === effectiveNodeId) ?? null;
  const selectedKind = selectedNode ? kinds.find((k) => k.id === selectedNode.kindId) : null;
  const isFollowing = conversation?.following ?? false;

  return (
    <div ref={containerRef} className="flex h-full min-h-0 min-w-0 flex-1 overflow-hidden">
      <div
        ref={treePaneRef}
        style={{ width: treeWidth }}
        className="flex shrink-0 flex-col bg-card"
      >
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
            selectedNodeId={effectiveNodeId}
            onSelectNode={setSelectedNodeId}
          />
        )}
      </div>

      {/* Перетягиваемая перегородка между деревом папок и чатом папки (хит-зона 12px справа, #1366). */}
      <div className="relative w-px shrink-0 bg-border">
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label={ui.common.resizePanel}
          title={ui.common.resizePanel}
          onPointerDown={onDividerDown}
          className="absolute inset-y-0 left-0 z-10 w-3 cursor-col-resize"
        />
      </div>

      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        {selectedNode ? (
          <>
            <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-border bg-card px-3">
              <div className="flex min-w-0 items-center gap-2">
                {selectedKind ? (
                  <NodeKindTile
                    icon={selectedKind.icon}
                    color={selectedKind.color}
                    className="size-5 rounded"
                  />
                ) : null}
                {selectedNode.code &&
                !(selectedNode.displayTitle ?? selectedNode.name).startsWith(selectedNode.code) ? (
                  <span className="shrink-0 font-mono text-label-sm text-muted-foreground tabular-nums">
                    {selectedNode.code}
                  </span>
                ) : null}
                <span
                  className="min-w-0 truncate text-sm font-medium text-foreground"
                  title={selectedNode.displayTitle ?? selectedNode.name}
                >
                  {selectedNode.displayTitle ?? selectedNode.name}
                </span>
              </div>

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
                    followMutation.mutate({
                      conversationId: conversation.id,
                      following: !isFollowing,
                    })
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
          </>
        ) : (
          <div className="flex h-full items-center justify-center bg-chat-zone p-6">
            <Empty>
              <EmptyTitle>{ui.chat.projectSpace.foldersSelectHint}</EmptyTitle>
            </Empty>
          </div>
        )}
      </div>
    </div>
  );
}
