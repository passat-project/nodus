import { useEffect, useRef } from 'react';
import type { ConversationListItem, ProjectNodesSummary } from '@nodus/contracts';

import type { ProjectSpaceTabId } from './project-space.js';

/** Локальный прыжок из «Поиска по проекту» или витрины «О проекте» (#1510). */
export interface LocalProjectSpaceJump {
  conversationId: string;
  conversation?: ConversationListItem | null;
  threadRootId: string | null;
  nonce: number;
}

/** Пытается применить переход к беседе внутри пространства проекта; возвращает `true` при успехе. */
function resolveAndNavigate(opts: {
  conversationId: string;
  conversation?: ConversationListItem | null;
  threadRootId?: string | null;
  channelConvId?: string;
  generalConvId?: string;
  nodesSummary?: ProjectNodesSummary;
  onSelectChannel: (threadRootId: string | null) => void;
  onSelectGeneral: () => void;
  onSelectFolder: (nodeId: string) => void;
  onSelectTask: (conversationId: string) => void;
  onSelectLetter: (conversationId: string) => void;
}): boolean {
  const {
    conversationId,
    conversation,
    threadRootId,
    channelConvId,
    generalConvId,
    nodesSummary,
    onSelectChannel,
    onSelectGeneral,
    onSelectFolder,
    onSelectTask,
    onSelectLetter,
  } = opts;

  const isChannel =
    conversation?.type === 'project_channel' ||
    (channelConvId != null && conversationId === channelConvId);
  if (isChannel) {
    onSelectChannel(threadRootId ?? null);
    return true;
  }

  const isGeneral =
    conversation?.type === 'project_chat' ||
    (generalConvId != null && conversationId === generalConvId);
  if (isGeneral) {
    onSelectGeneral();
    return true;
  }

  if (conversation?.type === 'task') {
    onSelectTask(conversationId);
    return true;
  }

  if (conversation?.type === 'letter') {
    onSelectLetter(conversationId);
    return true;
  }

  const folderNodeId =
    conversation?.type === 'project_node'
      ? (conversation.node?.id ?? null)
      : (nodesSummary?.items.find((item) => item.conversationId === conversationId)?.nodeId ??
        null);
  if (folderNodeId) {
    onSelectFolder(folderNodeId);
    return true;
  }
  return false;
}

/**
 * Внешняя и локальная навигация внутри `ProjectSpace` (прыжок из поиска, уведомлений,
 * «Обратных ссылок» и витрины «О проекте», Р11 #1395, #1510): раздельно отслеживает
 * внешний deep-link и локальный `localJump`, чтобы сброс `localJump` после применения
 * никогда не откатывал пользователя обратно на старый внешний `targetConversationId`.
 */
export function useProjectSpaceTargetNav(opts: {
  targetConversationId?: string;
  targetConversation?: ConversationListItem | null;
  targetThreadRootId?: string | null;
  /** Счётчик явных внешних переходов — форсирует повторное открытие той же беседы (#2052). */
  targetNavNonce?: number;
  localJump?: LocalProjectSpaceJump | null;
  channelConvId?: string;
  generalConvId?: string;
  nodesSummary?: ProjectNodesSummary;
  onSelectChannel: (threadRootId: string | null) => void;
  onSelectGeneral: () => void;
  onSelectFolder: (nodeId: string) => void;
  onSelectTask: (conversationId: string) => void;
  onSelectLetter: (conversationId: string) => void;
  onSelectTab?: (tab: ProjectSpaceTabId) => void;
  /** Вызывается после успешного применения `localJump`. */
  onLocalJumpApplied?: () => void;
}) {
  const appliedExternalRef = useRef<string | null>(null);
  const appliedLocalRef = useRef<number | null>(null);
  const {
    targetConversationId,
    targetConversation,
    targetThreadRootId,
    targetNavNonce = 0,
    localJump,
    channelConvId,
    generalConvId,
    nodesSummary,
    onSelectChannel,
    onSelectGeneral,
    onSelectFolder,
    onSelectTask,
    onSelectLetter,
    onLocalJumpApplied,
  } = opts;

  useEffect(() => {
    const externalKey = targetConversationId
      ? `${targetConversationId}:${targetThreadRootId ?? ''}:${targetNavNonce}`
      : null;

    if (localJump && appliedLocalRef.current !== localJump.nonce) {
      const ok = resolveAndNavigate({
        conversationId: localJump.conversationId,
        conversation: localJump.conversation,
        threadRootId: localJump.threadRootId,
        channelConvId,
        generalConvId,
        nodesSummary,
        onSelectChannel,
        onSelectGeneral,
        onSelectFolder,
        onSelectTask,
        onSelectLetter,
      });
      if (ok) {
        appliedLocalRef.current = localJump.nonce;
        // Фиксируем текущий внешний deep-link как уже обработанный, чтобы сброс `localJump` не вернул старую цель.
        if (externalKey) appliedExternalRef.current = externalKey;
        onLocalJumpApplied?.();
      }
      return;
    }

    if (!externalKey || !targetConversationId) return;
    if (appliedExternalRef.current === externalKey) return;

    const ok = resolveAndNavigate({
      conversationId: targetConversationId,
      conversation: targetConversation,
      threadRootId: targetThreadRootId,
      channelConvId,
      generalConvId,
      nodesSummary,
      onSelectChannel,
      onSelectGeneral,
      onSelectFolder,
      onSelectTask,
      onSelectLetter,
    });
    if (ok) appliedExternalRef.current = externalKey;
  }, [
    channelConvId,
    generalConvId,
    localJump,
    nodesSummary,
    onLocalJumpApplied,
    onSelectChannel,
    onSelectFolder,
    onSelectGeneral,
    onSelectLetter,
    onSelectTask,
    targetConversation,
    targetConversationId,
    targetNavNonce,
    targetThreadRootId,
  ]);
}
