import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type Dispatch,
  type RefObject,
  type SetStateAction,
} from 'react';
import type { ProjectNode, ProjectNodeSummaryItem } from '@nodus/contracts';

import { useProjectConversation } from '../../../../shared/chat/chat-queries.js';
import {
  stageMessengerConversation,
  stageMessengerNavigation,
  stageMessengerProjectFolder,
} from '../../../../shared/chat/messenger-nav.js';
import {
  useProjectChatConversation,
  useProjectNodesSummary,
} from '../../../../shared/chat/project-space-queries.js';
import { subscribeProjectFolderFocus } from '../../../../shared/lib/card-bridge.js';
import type { useOpenCard } from '../../../../app/shell/use-card-stack.js';
import type { StructureRow } from './structure-tree.js';
import { readRootFontSizePx } from './use-structure-virtual-window.js';

/**
 * Сводка чатов папок (`project_node`) и переход в Мессенджер поверх карточки проекта (#2068).
 * Запросы включаются только для активных участников проекта (`isParticipant`),
 * чтобы не ловить 404 у не-участников открытого проекта.
 */
export function useStructureFolderChat(
  projectId: string,
  isParticipant: boolean,
  openCard: ReturnType<typeof useOpenCard>,
) {
  const { data: nodesSummary } = useProjectNodesSummary(projectId, isParticipant);
  const { data: generalChat } = useProjectChatConversation(projectId, isParticipant);
  const { data: channelConv } = useProjectConversation(projectId, isParticipant);

  const summaryByNodeId = useMemo<ReadonlyMap<string, ProjectNodeSummaryItem>>(() => {
    const map = new Map<string, ProjectNodeSummaryItem>();
    for (const item of nodesSummary?.items ?? []) {
      map.set(item.nodeId, item);
    }
    return map;
  }, [nodesSummary]);

  const openFolderChat = useCallback(
    (node: ProjectNode) => {
      const existingConvId = summaryByNodeId.get(node.id)?.conversationId ?? null;
      if (existingConvId) {
        stageMessengerConversation(existingConvId);
        stageMessengerNavigation(existingConvId, null);
        openCard({ kind: 'messenger', id: existingConvId });
        return;
      }
      // Пустая ленивая папка без беседы: открываем пространство проекта через якорь общего чата/канала
      // и через tab-scoped staging сразу выбираем вкладку «Папки» с нужным `node.id`.
      const anchorId = generalChat?.id ?? channelConv?.id ?? null;
      if (!anchorId) return;
      stageMessengerProjectFolder(projectId, node.id);
      stageMessengerConversation(anchorId);
      stageMessengerNavigation(anchorId, null);
      openCard({ kind: 'messenger', id: anchorId });
    },
    [summaryByNodeId, generalChat?.id, channelConv?.id, projectId, openCard],
  );

  const canOpenChat = isParticipant && Boolean(generalChat?.id ?? channelConv?.id ?? nodesSummary);

  return { summaryByNodeId, canOpenChat, openFolderChat };
}

/**
 * Авто-раскрытие всех свёрнутых предков и прокрутка к целевой папке при переходе
 * из хлебной крошки задачи или ссылки на папку (#2068). Устойчиво к первому маунту
 * (ждёт загрузки `nodes`) и виртуализации (прокручивает `containerRef` по индексу строки).
 */
export function useStructureFolderReveal({
  projectId,
  nodes,
  treeRows,
  setCollapsed,
  setPropertiesId,
  setActiveNodeId,
  containerRef,
}: {
  projectId: string;
  nodes: readonly ProjectNode[];
  treeRows: readonly StructureRow[];
  setCollapsed: Dispatch<SetStateAction<ReadonlySet<string>>>;
  setPropertiesId: (id: string | null) => void;
  setActiveNodeId: (id: string | null) => void;
  containerRef: RefObject<HTMLDivElement | null>;
}) {
  const [pendingRevealId, setPendingRevealId] = useState<string | null>(null);

  useEffect(
    () =>
      subscribeProjectFolderFocus(projectId, (focusNodeId) => {
        setPropertiesId(focusNodeId);
        setActiveNodeId(focusNodeId);
        setPendingRevealId(focusNodeId);
      }),
    [projectId, setPropertiesId, setActiveNodeId],
  );

  // Шаг 1: как только узлы загружены, снимаем collapse со всех предков целевой папки.
  useEffect(() => {
    if (!pendingRevealId || nodes.length === 0) return;
    const byId = new Map(nodes.map((n) => [n.id, n]));
    const target = byId.get(pendingRevealId);
    if (!target) return;

    const ancestorsToExpand: string[] = [];
    const seen = new Set<string>([target.id]);
    let cursor = target.parentId;
    while (cursor && !seen.has(cursor)) {
      seen.add(cursor);
      ancestorsToExpand.push(cursor);
      cursor = byId.get(cursor)?.parentId ?? null;
    }

    if (ancestorsToExpand.length > 0) {
      setCollapsed((prev) => {
        let changed = false;
        const next = new Set(prev);
        for (const ancestorId of ancestorsToExpand) {
          if (next.delete(ancestorId)) changed = true;
        }
        return changed ? next : prev;
      });
    }
  }, [pendingRevealId, nodes, setCollapsed]);

  // Шаг 2: после появления строки в `treeRows` прокручиваем к ней контейнер.
  useEffect(() => {
    if (!pendingRevealId) return;
    const rowIndex = treeRows.findIndex(
      (row) => row.kind === 'node' && row.node.id === pendingRevealId,
    );
    if (rowIndex < 0) return;

    const container = containerRef.current;
    if (container) {
      const rem = readRootFontSizePx();
      const rowHeightPx = 3 * rem;
      const targetTop = Math.max(0, rowIndex * rowHeightPx - container.clientHeight / 3);
      container.scrollTo({ top: targetTop, behavior: 'smooth' });
    }
    setPendingRevealId(null);
  }, [pendingRevealId, treeRows, containerRef]);
}
