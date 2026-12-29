import { ErrorCode } from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import type { LetterChatReader } from '../../correspondence/ports/letter-chat-reader.port.js';
import type { ProjectReader } from '../../projects/ports/project-reader.port.js';
import type { TaskChatReader } from '../../tasks/ports/task-chat-reader.port.js';
import type { ConversationsRepository } from '../conversations/conversations.repository.js';
import { isConfidentialConversation } from './messages-send-prepare.js';

/** Тип метаданных беседы из `ConversationsRepository.findTypeAndPermissions`. */
export type ForwardConversationMeta = NonNullable<
  Awaited<ReturnType<ConversationsRepository['findTypeAndPermissions']>>
>;

/** Итог проверки политики пересылки внутри `tx` (#2006). */
export interface ForwardPrivacyDecision {
  /** Метаданные целевой беседы (переиспользуются в `MessageActionsService.forward` без повторного SELECT). */
  targetConversation: ForwardConversationMeta | null;
  sourceConfidential: boolean;
  targetConfidential: boolean;
}

/**
 * Внутренний сигнал повтора транзакции при редкой гонке: реальный `projectId`
 * задачи/письма под `FOR SHARE` не входил в заранее заблокированный список `projects`
 * (например, `conversations.project_id` ещё не обновился из outbox или сработал
 * конкурентный перенос). Повторная транзакция лочит обнаруженные проекты строго ДО задач/писем.
 */
export class ForwardPrivacyRetryError extends Error {
  constructor(readonly extraProjectIds: readonly string[]) {
    super('Forward privacy check needs retry with newly discovered project IDs');
    this.name = 'ForwardPrivacyRetryError';
  }
}

/** Зависимости проверки политики пересылки внутри `tx`. */
export interface ForwardPrivacyParams {
  conversations: Partial<
    Pick<ConversationsRepository, 'findLetterId' | 'findTaskId' | 'findTypeAndPermissions'>
  >;
  letterChat?: Pick<
    LetterChatReader,
    'textDeniedLetterIds' | 'letterPrivacyStates' | 'projectIdAndClosed' | 'forwardPrivacyStates'
  >;
  taskChat?: Pick<
    TaskChatReader,
    'confidentialTaskIds' | 'projectIdAndClosed' | 'forwardPrivacyStates'
  >;
  projectReader?: Pick<ProjectReader, 'knowledgeStates'>;
  sourceConversationId: string;
  targetConversationId: string;
  tx: TransactionClient;
  /** Дополнительные `projectId`, обнаруженные на предыдущей попытке для захвата `FOR SHARE` в каноническом порядке. */
  extraProjectIds?: readonly string[];
  /** Разрешён ли повтор транзакции при обнаружении нового `projectId` (для защиты от бесконечного цикла). */
  allowRetry?: boolean;
}

interface EntityPrivacyState {
  projectId: string | null;
  confidential: boolean;
  deleted: boolean;
}

interface ConversationEval {
  confidential: boolean;
  liveProjectId: string | null;
}

/** Читает состояния задач под `ORDER BY id ASC FOR SHARE` (с фолбэком для упрощённых unit-моков). */
async function loadTasksPrivacyLocked(
  taskIds: readonly string[],
  taskChat: ForwardPrivacyParams['taskChat'],
  tx: TransactionClient,
): Promise<Map<string, EntityPrivacyState>> {
  const unique = [...new Set(taskIds)].sort();
  if (unique.length === 0 || !taskChat) return new Map();
  if (typeof taskChat.forwardPrivacyStates === 'function') {
    return taskChat.forwardPrivacyStates(unique, tx);
  }
  const denied = taskChat.confidentialTaskIds
    ? await taskChat.confidentialTaskIds(unique, tx)
    : new Set(unique);
  const map = new Map<string, EntityPrivacyState>();
  for (const id of unique) {
    const st = taskChat.projectIdAndClosed ? await taskChat.projectIdAndClosed(id, tx) : null;
    if (st)
      map.set(id, {
        projectId: st.projectId,
        confidential: denied.has(id),
        deleted: st.deleted !== false,
      });
    else if (!denied.has(id)) map.set(id, { projectId: null, confidential: false, deleted: false });
  }
  return map;
}

/** Читает состояния писем под `ORDER BY id ASC FOR SHARE` (с фолбэком для упрощённых unit-моков). */
async function loadLettersPrivacyLocked(
  letterIds: readonly string[],
  letterChat: ForwardPrivacyParams['letterChat'],
  tx: TransactionClient,
): Promise<Map<string, EntityPrivacyState>> {
  const unique = [...new Set(letterIds)].sort();
  if (unique.length === 0 || !letterChat) return new Map();
  if (typeof letterChat.forwardPrivacyStates === 'function') {
    return letterChat.forwardPrivacyStates(unique, tx);
  }
  const denied = await letterChat.textDeniedLetterIds(unique, tx);
  const privacyMap = letterChat.letterPrivacyStates
    ? await letterChat.letterPrivacyStates(unique, tx)
    : null;
  const map = new Map<string, EntityPrivacyState>();
  for (const id of unique) {
    if (privacyMap) {
      const st = privacyMap.get(id);
      if (st) {
        map.set(id, {
          projectId: st.projectId,
          confidential: st.confidential || denied.has(id),
          deleted: st.deletedAt !== null,
        });
      }
      continue;
    }
    const st = letterChat.projectIdAndClosed ? await letterChat.projectIdAndClosed(id, tx) : null;
    if (st)
      map.set(id, {
        projectId: st.projectId,
        confidential: denied.has(id),
        deleted: st.deleted !== false,
      });
    else if (!denied.has(id)) map.set(id, { projectId: null, confidential: false, deleted: false });
  }
  return map;
}

/** Вспомогательная структура для оценки беседы в `evaluateConversation`. */
interface EvalMaps {
  tasks: ReadonlyMap<string, EntityPrivacyState>;
  letters: ReadonlyMap<string, EntityPrivacyState>;
  projects: ReadonlyMap<string, { status: string; visibility: 'open' | 'secret'; name: string }>;
  hasProjectReader: boolean;
}

/** Вычисляет приватность и живой `projectId` беседы строго по уже заблокированным состояниям. */
function evaluateConversation(
  meta: ForwardConversationMeta | null,
  links: { taskId: string | null; letterId: string | null },
  maps: EvalMaps,
): ConversationEval {
  if (!meta) return { confidential: true, liveProjectId: null };
  const projectIsOpen = (pid: string | null): boolean =>
    pid === null || (maps.hasProjectReader && maps.projects.get(pid)?.visibility === 'open');
  if (meta.type === 'task') {
    const state = links.taskId ? maps.tasks.get(links.taskId) : undefined;
    if (!state || state.deleted) return { confidential: true, liveProjectId: null };
    return {
      confidential: state.confidential || !projectIsOpen(state.projectId),
      liveProjectId: state.projectId,
    };
  }
  if (meta.type === 'letter') {
    const state = links.letterId ? maps.letters.get(links.letterId) : undefined;
    if (!state || state.deleted) return { confidential: true, liveProjectId: null };
    return {
      confidential: state.confidential || !projectIsOpen(state.projectId),
      liveProjectId: state.projectId,
    };
  }
  if (meta.type === 'project_node') {
    // Удалённая или закрытая папка (`nodeId === null` / `entityClosed`) не допускает пересылку (#2006).
    if (!meta.projectId || !meta.nodeId || meta.entityClosed === true) {
      return { confidential: true, liveProjectId: null };
    }
    return { confidential: !projectIsOpen(meta.projectId), liveProjectId: meta.projectId };
  }
  if (meta.type === 'project_chat' || meta.type === 'project_channel') {
    if (meta.type === 'project_chat' && !meta.projectId) {
      return { confidential: true, liveProjectId: null };
    }
    if (meta.projectId) {
      return { confidential: !projectIsOpen(meta.projectId), liveProjectId: meta.projectId };
    }
  }
  return { confidential: false, liveProjectId: null };
}

/** Извлекает `taskId`/`letterId` из метаданных беседы с фолбэком на отдельные методы репозитория для старых моков. */
async function resolveEntityLinks(
  meta: ForwardConversationMeta | null,
  conversationId: string,
  conversations: ForwardPrivacyParams['conversations'],
  tx: TransactionClient,
): Promise<{ taskId: string | null; letterId: string | null }> {
  const taskId =
    meta?.taskId !== undefined
      ? meta.taskId
      : typeof conversations.findTaskId === 'function'
        ? await conversations.findTaskId(conversationId, tx)
        : null;
  const letterId =
    meta?.letterId !== undefined
      ? meta.letterId
      : typeof conversations.findLetterId === 'function'
        ? await conversations.findLetterId(conversationId, tx)
        : null;
  return { taskId, letterId };
}

/**
 * Проверяет допустимость пересылки сообщений между беседами по политике приватности (#2006, ADR-0050):
 * - в ту же беседу (включая треды) — разрешено;
 * - из открытой/личной/групповой беседы в любую беседу (включая секретный проект и
 *   конфиденциальные чаты) — разрешено (вложения изолируются клонированием в `MessageActionsService`);
 * - из беседы секретного проекта (включая подключённые к нему задачи и письма, в т.ч.
 *   конфиденциальные) в другую живую беседу того же секретного проекта — разрешено;
 * - из секретного проекта или конфиденциальной беседы наружу (личный/групповой чат, открытый
 *   проект, другой секретный проект, вне проекта либо удалённая сущность) — запрещено
 *   с кодом `CHAT_CONFIDENTIAL_FORWARD_FORBIDDEN` (403).
 *
 * Канонический порядок `FOR SHARE` внутри `tx`: `projects (ORDER BY id ASC)` →
 * `tasks (ORDER BY id ASC)` → `letters (ORDER BY id ASC)` (исключает TOCTOU и AB-BA deadlock 40P01).
 */
export async function assertForwardConversationsAllowed(
  params: ForwardPrivacyParams,
): Promise<ForwardPrivacyDecision> {
  const { conversations, letterChat, taskChat, projectReader, tx } = params;

  // Фолбэк для старых минимальных unit-моков без `findTypeAndPermissions`.
  if (typeof conversations.findTypeAndPermissions !== 'function') {
    if (params.targetConversationId === params.sourceConversationId) {
      return { targetConversation: null, sourceConfidential: false, targetConfidential: false };
    }
    const sourceConfidential = await isConfidentialConversation(
      conversations,
      letterChat,
      taskChat,
      params.sourceConversationId,
      tx,
      projectReader,
    );
    if (sourceConfidential) {
      throw new DomainException(
        ErrorCode.CHAT_CONFIDENTIAL_FORWARD_FORBIDDEN,
        'Forwarding from confidential conversations is forbidden',
      );
    }
    const targetConfidential = await isConfidentialConversation(
      conversations,
      letterChat,
      taskChat,
      params.targetConversationId,
      tx,
      projectReader,
    );
    return { targetConversation: null, sourceConfidential: false, targetConfidential };
  }

  const sameConversation = params.targetConversationId === params.sourceConversationId;
  const targetMeta = await conversations.findTypeAndPermissions(params.targetConversationId, tx);
  if (!targetMeta) throw DomainException.notFound('Conversation not found');
  const sourceMeta = sameConversation
    ? targetMeta
    : await conversations.findTypeAndPermissions(params.sourceConversationId, tx);

  const [sourceLinks, targetLinks] = await Promise.all([
    resolveEntityLinks(sourceMeta, params.sourceConversationId, conversations, tx),
    sameConversation
      ? Promise.resolve<{ taskId: string | null; letterId: string | null } | null>(null)
      : resolveEntityLinks(targetMeta, params.targetConversationId, conversations, tx),
  ]);
  const effectiveTargetLinks = targetLinks ?? sourceLinks;

  const hintProjectIds = [
    ...new Set(
      [sourceMeta?.projectId, targetMeta.projectId, ...(params.extraProjectIds ?? [])].filter(
        (id): id is string => Boolean(id),
      ),
    ),
  ].sort();

  // Канонический порядок блокировок FOR SHARE: projects → tasks → letters.
  const lockedProjects =
    hintProjectIds.length > 0 && projectReader
      ? await projectReader.knowledgeStates(hintProjectIds, tx, { lockForShare: true })
      : new Map<string, { status: string; visibility: 'open' | 'secret'; name: string }>();

  const taskIds = [
    ...(sourceMeta?.type === 'task' && sourceLinks.taskId ? [sourceLinks.taskId] : []),
    ...(targetMeta.type === 'task' && effectiveTargetLinks.taskId
      ? [effectiveTargetLinks.taskId]
      : []),
  ];
  const letterIds = [
    ...(sourceMeta?.type === 'letter' && sourceLinks.letterId ? [sourceLinks.letterId] : []),
    ...(targetMeta.type === 'letter' && effectiveTargetLinks.letterId
      ? [effectiveTargetLinks.letterId]
      : []),
  ];

  const lockedTasks = await loadTasksPrivacyLocked(taskIds, taskChat, tx);
  const lockedLetters = await loadLettersPrivacyLocked(letterIds, letterChat, tx);
  const hintSet = new Set(hintProjectIds);
  const missingProjects = [
    ...[...lockedTasks.values()].map((t) => t.projectId),
    ...[...lockedLetters.values()].map((l) => l.projectId),
  ].filter((pid): pid is string => pid !== null && !hintSet.has(pid));
  if (missingProjects.length > 0 && params.allowRetry) {
    throw new ForwardPrivacyRetryError([...new Set([...hintProjectIds, ...missingProjects])]);
  }

  const hasProjectReader = Boolean(projectReader);
  const evalMaps: EvalMaps = {
    tasks: lockedTasks,
    letters: lockedLetters,
    projects: lockedProjects,
    hasProjectReader,
  };
  const sourceEval = evaluateConversation(sourceMeta, sourceLinks, evalMaps);
  const targetEval = sameConversation
    ? sourceEval
    : evaluateConversation(targetMeta, effectiveTargetLinks, evalMaps);

  if (sameConversation || !sourceEval.confidential) {
    return {
      targetConversation: targetMeta,
      sourceConfidential: sourceEval.confidential,
      targetConfidential: targetEval.confidential,
    };
  }

  // Источник конфиденциален: разрешаем пересылку строго в живую беседу того же секретного проекта.
  const sharedProjectId = sourceEval.liveProjectId;
  if (
    sharedProjectId !== null &&
    sharedProjectId === targetEval.liveProjectId &&
    hasProjectReader &&
    lockedProjects.get(sharedProjectId)?.visibility === 'secret'
  ) {
    return {
      targetConversation: targetMeta,
      sourceConfidential: true,
      targetConfidential: true,
    };
  }

  throw new DomainException(
    ErrorCode.CHAT_CONFIDENTIAL_FORWARD_FORBIDDEN,
    'Forwarding from confidential conversations is forbidden',
  );
}
