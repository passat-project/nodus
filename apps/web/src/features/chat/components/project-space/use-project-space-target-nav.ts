import { useEffect, useRef } from 'react';
import type { ConversationListItem, ProjectNodesSummary } from '@nodus/contracts';

import type { ProjectSpaceTabId } from './project-space.js';

/**
 * Внешняя навигация внутри `ProjectSpace` (прыжок из поиска, уведомлений и
 * «Обратных ссылок», Р11 #1395): по `targetConversationId` и `targetThreadRootId`
 * один раз переключает активную вкладку (`channel`/`general`/`folders`), открывает
 * целевой тред или целевую папку, не перебивая последующие ручные клики пользователя.
 */
export function useProjectSpaceTargetNav(opts: {
  targetConversationId?: string;
  targetConversation?: ConversationListItem | null;
  targetThreadRootId?: string | null;
  channelConvId?: string;
  generalConvId?: string;
  nodesSummary?: ProjectNodesSummary;
  onSelectChannel: (threadRootId: string | null) => void;
  onSelectGeneral: () => void;
  onSelectFolder: (nodeId: string) => void;
  onSelectTab?: (tab: ProjectSpaceTabId) => void;
}) {
  const appliedTargetRef = useRef<string | null>(null);
  const {
    targetConversationId,
    targetConversation,
    targetThreadRootId,
    channelConvId,
    generalConvId,
    nodesSummary,
    onSelectChannel,
    onSelectGeneral,
    onSelectFolder,
  } = opts;

  useEffect(() => {
    if (!targetConversationId) return;
    const targetKey = `${targetConversationId}:${targetThreadRootId ?? ''}`;
    if (appliedTargetRef.current === targetKey) return;

    const isChannel =
      targetConversation?.type === 'project_channel' ||
      (channelConvId != null && targetConversationId === channelConvId);
    if (isChannel) {
      appliedTargetRef.current = targetKey;
      onSelectChannel(targetThreadRootId ?? null);
      return;
    }

    const isGeneral =
      targetConversation?.type === 'project_chat' ||
      (generalConvId != null && targetConversationId === generalConvId);
    if (isGeneral) {
      appliedTargetRef.current = targetKey;
      onSelectGeneral();
      return;
    }

    const folderNodeId =
      targetConversation?.type === 'project_node'
        ? (targetConversation.node?.id ?? null)
        : (nodesSummary?.items.find((item) => item.conversationId === targetConversationId)
            ?.nodeId ?? null);
    if (folderNodeId) {
      appliedTargetRef.current = targetKey;
      onSelectFolder(folderNodeId);
    }
  }, [
    channelConvId,
    generalConvId,
    nodesSummary,
    onSelectChannel,
    onSelectFolder,
    onSelectGeneral,
    targetConversation?.node?.id,
    targetConversation?.type,
    targetConversationId,
    targetThreadRootId,
  ]);
}
