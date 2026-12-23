import type {
  MentionSuggestionsResponse,
  SearchLetterHit,
  SearchProjectHit,
  SearchProjectNodeHit,
  SearchTaskHit,
} from '@nodus/contracts';

import type { MockActor } from '../../../../shared/mocks/mock-actor.js';
import { mockSearchDocuments } from './search-mock-corpus.js';
import { buildMockSearchHit } from './search-mock-hit.js';

/**
 * Свежие подсказки для `++`/`@@` и окна «Ссылка» (`GET /api/v1/search/mention-suggestions`, #1395):
 * до 4 видимых сущностей на каждый вид (`task`, `letter`, `project`, `project_node`),
 * сначала объекты указанного `projectId`, затем по `sourceUpdatedAt DESC`.
 */
export function runMockMentionSuggestions(
  projectId: string | undefined,
  actor: MockActor,
  onlyProject = false,
): MentionSuggestionsResponse {
  const docs = mockSearchDocuments(actor);
  const pick = <T extends 'task' | 'letter' | 'project' | 'project_node'>(kind: T) =>
    docs
      .filter((d) => {
        if (d.type !== kind) return false;
        if (onlyProject && projectId) {
          return d.projectId === projectId || d.id === projectId;
        }
        return true;
      })
      .sort((a, b) => {
        const aBoost = projectId && (a.projectId === projectId || a.id === projectId) ? 1 : 0;
        const bBoost = projectId && (b.projectId === projectId || b.id === projectId) ? 1 : 0;
        if (aBoost !== bBoost) return bBoost - aBoost;
        return b.sourceUpdatedAt.localeCompare(a.sourceUpdatedAt);
      })
      .slice(0, 4)
      .map((doc) =>
        buildMockSearchHit(
          { doc, base: 1, match: 'exact', reasons: ['recent'] },
          actor,
          doc.title,
          'instant',
        ),
      );

  return {
    groups: {
      task: pick('task') as SearchTaskHit[],
      letter: pick('letter') as SearchLetterHit[],
      project: pick('project') as SearchProjectHit[],
      project_node: pick('project_node') as SearchProjectNodeHit[],
    },
  };
}
