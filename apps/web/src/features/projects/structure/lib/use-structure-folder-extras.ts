import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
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
import { useTabId } from '../../../../shared/lib/tab-context.js';
import type { useOpenCard } from '../../../../app/shell/use-card-stack.js';
import type { StructureRow } from './structure-tree.js';
import { readRootFontSizePx } from './use-structure-virtual-window.js';

/**
 * Сводка чатов папок (`project_node`) и переход в Мессенджер поверх карточки проекта (#2068).
 * Запросы включаются только для активных участников проекта (`isParticipant`),
 * чтобы не ловить 404 у не-участников открытого проекта; `openFolderChat` стабилен
 * через `useRef`, чтобы не попадать в `stale closure` мемоизированной `StructureNodeRow`.
 */
export function useStructureFolderChat(
  projectId: string,
  isParticipant: boolean,
  openCard: ReturnType<typeof useOpenCard>,
) {
  const tabId = useTabId();
  const { data: nodesSummary } = useProjectNodesSummary(projectId, isParticipant);
  // Канал проекта загружается без фонового поллинга и служит основным якорем пустых папок;
  // общий чат запрашиваем только в редком случае, когда канал отсутствует (`null`).
  const { data: channelConv } = useProjectConversation(projectId, isParticipant);
  const { data: generalChat } = useProjectChatConversation(
    projectId,
    isParticipant && channelConv === null,
  );

  const summaryByNodeId = useMemo<ReadonlyMap<string, ProjectNodeSummaryItem>>(() => {
    const map = new Map<string, ProjectNodeSummaryItem>();
    for (const item of nodesSummary?.items ?? []) {
      map.set(item.nodeId, item);
    }
    return map;
  }, [nodesSummary]);

  const latestRef = useRef({
    summaryByNodeId,
    channelConvId: channelConv?.id ?? null,
    generalChatId: generalChat?.id ?? null,
    projectId,
    openCard,
    tabId,
  });
  latestRef.current = {
    summaryByNodeId,
    channelConvId: channelConv?.id ?? null,
    generalChatId: generalChat?.id ?? null,
    projectId,
    openCard,
    tabId,
  };

  const openFolderChat = useCallback((node: ProjectNode) => {
    const current = latestRef.current;
    const existingConvId = current.summaryByNodeId.get(node.id)?.conversationId ?? null;
    if (existingConvId) {
      stageMessengerConversation(existingConvId, current.tabId);
      stageMessengerNavigation(existingConvId, null, current.tabId);
      current.openCard({ kind: 'messenger', id: existingConvId });
      return;
    }
    // Пустая ленивая папка без беседы: открываем пространство проекта через якорь канала/общего чата
    // и через tab-scoped staging сразу выбираем вкладку «Папки» с нужным `node.id`.
    const anchorId = current.channelConvId ?? current.generalChatId ?? null;
    if (!anchorId) return;
    stageMessengerProjectFolder(current.projectId, node.id, {
      tabId: current.tabId,
      anchorConversationId: anchorId,
    });
    stageMessengerConversation(anchorId, current.tabId);
    stageMessengerNavigation(anchorId, null, current.tabId);
    current.openCard({ kind: 'messenger', id: anchorId });
  }, []);

  const canOpenChat = isParticipant && Boolean(channelConv?.id ?? generalChat?.id ?? nodesSummary);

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
    if (!target) {
      // Целевая папка удалена или отсутствует среди загруженных узлов — сбрасываем ожидание.
      setPendingRevealId(null);
      return;
    }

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
