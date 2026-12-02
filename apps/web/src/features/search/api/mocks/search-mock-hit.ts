import type { SearchHit, SearchMatch, SearchReason, SearchSourceType } from '@nodus/contracts';

import type { MockActor } from '../../../../shared/mocks/mock-actor.js';
import { conversationLabel, HALF_LIFE_DAYS, type MockDocument } from './search-mock-corpus.js';

/**
 * Сборка типизированного результата `SearchHit` из оценённого мок-документа (#952, #1208).
 * Вынесена из `search-mock.ts` для соблюдения I5 (≤ 300 строк).
 */

/** Оценённый документ мок-корпуса до финального расчёта веса и формирования `SearchHit`. */
export interface ScoredMockDocument {
  doc: MockDocument;
  base: number;
  match: SearchMatch;
  reasons: SearchReason[];
}

/** Весовой коэффициент типа сущности при финальном ранжировании мок-поиска. */
const TYPE_WEIGHT: Record<SearchSourceType, number> = {
  project: 1.1,
  employee: 1.1,
  task: 1.05,
  letter: 1.05,
  kb_page: 1.05,
  message: 0.95,
};

/** Буст документов, где текущий актёр выступает участником (задачи и письма). */
function participantBoost(scored: ScoredMockDocument, actor: MockActor): number {
  const { doc } = scored;
  if (doc.type !== 'task' && doc.type !== 'letter') return 1;
  if (!doc.participantIds.includes(actor.id)) return 1;
  if (!scored.reasons.includes('participant')) scored.reasons.push('participant');
  return 1.1;
}

/** Преобразует оценённый документ мок-корпуса в элемент выдачи `SearchHit`. */
export function buildMockSearchHit(
  scored: ScoredMockDocument,
  actor: MockActor,
  snippet: string,
): SearchHit {
  const { doc } = scored;
  const raw = scored.base * TYPE_WEIGHT[doc.type] * participantBoost(scored, actor);
  const ageDays = Math.max(0, (Date.now() - Date.parse(doc.sourceCreatedAt)) / 86_400_000);
  const halfLife = HALF_LIFE_DAYS[doc.type];
  const recency = halfLife === null ? 1 : 0.7 + 0.3 * Math.exp(-ageDays / halfLife);
  const score = Math.min(1, Math.round(raw * recency * 10_000) / 10_000);
  const base = {
    id: doc.id,
    title: doc.title,
    snippet,
    score,
    match: scored.match,
    reasons: scored.reasons,
    sourceCreatedAt: doc.sourceCreatedAt,
  };
  switch (doc.type) {
    case 'task':
      return {
        ...base,
        type: 'task',
        meta: {
          number: doc.taskNumber ?? null,
          projectId: doc.projectId,
          projectName: doc.projectName,
          deadline: null,
        },
      };
    case 'letter':
      return {
        ...base,
        type: 'letter',
        meta: {
          regNumber: doc.regNumber ?? null,
          counterpartyId: doc.counterpartyId,
          counterpartyName: doc.counterpartyName,
          direction: doc.direction ?? 'incoming',
        },
      };
    case 'message': {
      const conversation = doc.conversation!;
      return {
        ...base,
        type: 'message',
        meta: {
          conversationId: conversation.id,
          conversationType: conversation.type,
          conversationLabel: conversationLabel(conversation),
          taskNumber: conversation.task?.number ?? null,
          regNumber: conversation.letter?.regNumber ?? null,
          messageId: doc.id,
          seq: doc.seq ?? 1,
          threadRootId: doc.threadRootId ?? null,
          authorId: doc.authorId,
          authorName: doc.authorName,
          createdAt: doc.sourceCreatedAt,
        },
      };
    }
    case 'project':
      return {
        ...base,
        type: 'project',
        meta: { code: doc.code ?? null, status: doc.status ?? 'active' },
      };
    case 'employee':
      return {
        ...base,
        type: 'employee',
        meta: {
          positionName: doc.positionName ?? null,
          departmentName: doc.departmentName ?? null,
          email: doc.email ?? null,
        },
      };
    case 'kb_page':
      return {
        ...base,
        type: 'kb_page',
        meta: {
          spaceId: doc.spaceId ?? '',
          spaceName: doc.spaceName ?? '',
          spaceKind: doc.spaceKind ?? 'corporate',
          projectId: doc.projectId,
          pathLabel: doc.pathLabel ?? '',
        },
      };
  }
}
