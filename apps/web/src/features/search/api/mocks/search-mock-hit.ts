import type {
  SearchHit,
  SearchMatch,
  SearchMatchMeta,
  SearchMatchSource,
  SearchMode,
  SearchReason,
  SearchSourceType,
} from '@nodus/contracts';
import { slugifyKbText } from '@nodus/contracts';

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
  project_node: 1.05,
  employee: 1.1,
  task: 1.05,
  letter: 1.05,
  kb_page: 1.05,
  file: 1.0,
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

/** Вычисляет метаданные смыслового попадания для мок-режима `mode=semantic` (#1253). */
function resolveMockSemanticFields(
  scored: ScoredMockDocument,
  score: number,
): { relevanceScore: number; matchSource: SearchMatchSource; matchMeta?: SearchMatchMeta } {
  const { doc } = scored;
  const relevanceScore = Math.max(0.35, Math.min(0.98, Math.round(score * 96) / 100));
  if (doc.type === 'kb_page') {
    const headingTitle = doc.pathLabel || doc.title;
    return {
      relevanceScore,
      matchSource: 'kb_section',
      matchMeta: {
        headingSlug: slugifyKbText(headingTitle, 64, 'section'),
        headingTitle,
      },
    };
  }
  if (doc.type === 'letter' && /\.pdf\b/i.test(doc.body)) {
    return {
      relevanceScore,
      matchSource: 'attachment_pdf',
      matchMeta: { page: 1, fileName: doc.body.match(/\S+\.pdf/i)?.[0] },
    };
  }
  if (scored.reasons.includes('title') || scored.reasons.includes('number')) {
    return { relevanceScore, matchSource: 'title' };
  }
  if (scored.reasons.includes('body')) {
    return { relevanceScore, matchSource: 'body' };
  }
  return { relevanceScore, matchSource: 'semantic' };
}

/** Преобразует оценённый документ мок-корпуса в элемент выдачи `SearchHit`. */
export function buildMockSearchHit(
  scored: ScoredMockDocument,
  actor: MockActor,
  snippet: string,
  mode: SearchMode = 'instant',
  opts?: { boostProjectId?: string; rawQuery?: string },
): SearchHit {
  const { doc } = scored;
  const projectBoost =
    opts?.boostProjectId &&
    (doc.projectId === opts.boostProjectId || doc.id === opts.boostProjectId)
      ? 1.35
      : 1;
  const raw = scored.base * TYPE_WEIGHT[doc.type] * participantBoost(scored, actor) * projectBoost;
  const ageDays = Math.max(0, (Date.now() - Date.parse(doc.sourceCreatedAt)) / 86_400_000);
  const halfLife = HALF_LIFE_DAYS[doc.type];
  const recency = halfLife === null ? 1 : 0.7 + 0.3 * Math.exp(-ageDays / halfLife);
  const score = Math.min(1, Math.round(raw * recency * 10_000) / 10_000);
  const semanticExtra = mode === 'semantic' ? resolveMockSemanticFields(scored, score) : {};
  const qLower = opts?.rawQuery?.trim().toLowerCase() ?? '';
  const matchedAttr =
    qLower.length > 0 && !doc.title.toLowerCase().includes(qLower)
      ? (doc.attrs?.find((a) => a.value.toLowerCase().includes(qLower)) ?? null)
      : null;
  const base = {
    id: doc.id,
    title: doc.title,
    snippet,
    score,
    ...semanticExtra,
    match: scored.match,
    reasons: scored.reasons,
    sourceCreatedAt: doc.sourceCreatedAt,
    matchedAttr,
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
    case 'project_node':
      return {
        ...base,
        type: 'project_node',
        meta: {
          projectId: doc.projectId ?? '',
          projectName: doc.projectName,
          code: doc.code ?? null,
          kindName: doc.kindName ?? null,
          kindIcon: doc.kindIcon ?? null,
          kindColor: doc.kindColor ?? null,
        },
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
    case 'file':
      return {
        ...base,
        type: 'file',
        meta: {
          ext: null,
          mime: 'application/octet-stream',
          size: 0,
          contextType: null,
          contextId: null,
          contextLabel: null,
          projectId: doc.projectId,
          projectName: doc.projectName,
        },
      };
  }
}
