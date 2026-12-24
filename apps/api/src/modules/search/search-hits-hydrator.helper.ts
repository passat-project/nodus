import type {
  AuthUser,
  EntityMentionKind,
  MentionSuggestionsResponse,
  SearchLetterHit,
  SearchProjectHit,
  SearchProjectNodeHit,
  SearchResponse,
  SearchSourceType,
  SearchTaskHit,
} from '@nodus/contracts';

import type { Prisma } from '../../generated/prisma/client.js';
import type { KbVisibilityReader } from '../../core/ports/kb-visibility.port.js';
import type { UserProfileReader } from '../../core/ports/user-profile.port.js';
import type { ChatConversationRef, ChatMembershipReader } from '../chat/membership-reader.port.js';
import type { CounterpartyReader } from '../crm/ports/counterparty-reader.port.js';
import type { ProjectReader } from '../projects/ports/project-reader.port.js';
import { toSearchHit, type SearchHitContext } from './search-hit.mapper.js';
import type {
  SearchRepository,
  SearchResultRow,
  VisibleFileContextRow,
} from './search.repository.js';

/** Порты, нужные для батч-гидрации имён и подписей строк поисковой выдачи (#952 Р9, #1395). */
export interface SearchHitsHydratorDeps {
  repo: SearchRepository;
  projects: ProjectReader;
  counterparties: CounterpartyReader;
  users: UserProfileReader;
  chat: ChatMembershipReader;
  kb: KbVisibilityReader;
}

/**
 * Батч-гидрация имён проектов, контрагентов, авторов, бесед и БЗ для строк выдачи поиска (#952 Р9, #1395).
 * Вынесена из `SearchService` по правилу I5 (≤ 300 строк).
 */
export async function hydrateSearchHits(
  deps: SearchHitsHydratorDeps,
  actor: AuthUser,
  rows: readonly SearchResultRow[],
  query: string,
  enabledTypes?: readonly SearchSourceType[],
  fileContextOpts?: {
    parentVisibility?: Prisma.Sql;
    projectId?: string;
    excludeConfidential?: boolean;
    secretProjectIds?: readonly string[];
  },
): Promise<SearchResponse['items']> {
  const projectIds = new Set<string>();
  const counterpartyIds = new Set<string>();
  const conversationIds = new Set<string>();
  const authorIds = new Set<string>();
  const kbSpaceIds = new Set<string>();
  const fileIds: string[] = [];

  for (const row of rows) {
    if (row.source_type === 'task' || row.source_type === 'project_node') {
      const id = row.payload['projectId'];
      if (typeof id === 'string') projectIds.add(id);
    }
    if (row.source_type === 'letter') {
      const id = row.payload['counterpartyId'];
      if (typeof id === 'string') counterpartyIds.add(id);
    }
    if (row.source_type === 'message') {
      const id = row.payload['conversationId'];
      if (typeof id === 'string') conversationIds.add(id);
      if (row.author_id) authorIds.add(row.author_id);
    }
    if (row.source_type === 'kb_page') {
      const id = row.payload['spaceId'];
      if (typeof id === 'string') kbSpaceIds.add(id);
    }
    if (row.source_type === 'file') {
      fileIds.push(row.source_id);
    }
  }

  // Выбираем лучший видимый текущему пользователю родительский контекст для каждого файла (#1833).
  const fileContextRows: VisibleFileContextRow[] =
    fileIds.length > 0 &&
    fileContextOpts?.parentVisibility &&
    typeof deps.repo.findVisibleFileContexts === 'function'
      ? await deps.repo.findVisibleFileContexts(fileIds, fileContextOpts.parentVisibility, {
          enabledTypes,
          projectId: fileContextOpts.projectId,
          excludeConfidential: fileContextOpts.excludeConfidential,
          secretProjectIds: fileContextOpts.secretProjectIds,
        })
      : [];
  const fileContexts = new Map<string, VisibleFileContextRow>(
    fileContextRows.map((entry) => [entry.file_id, entry]),
  );
  for (const ctx of fileContextRows) {
    if (ctx.project_id) projectIds.add(ctx.project_id);
    if (ctx.conversation_id) conversationIds.add(ctx.conversation_id);
    if (ctx.space_id) kbSpaceIds.add(ctx.space_id);
  }

  const [projectRefs, counterpartyRefs, authorRefs, conversations, kbSpaces] = await Promise.all([
    deps.projects.refsFor(actor, [...projectIds]),
    deps.counterparties.refs([...counterpartyIds]),
    deps.users.findRefs([...authorIds]),
    deps.chat.conversationRefs([...conversationIds]),
    deps.kb.spaceMeta([...kbSpaceIds]),
  ]);
  const conversationMap = new Map<string, ChatConversationRef>(
    conversations.map((ref) => [ref.id, ref]),
  );
  const tasksEnabled = !enabledTypes || enabledTypes.includes('task');
  const lettersEnabled = !enabledTypes || enabledTypes.includes('letter');
  const taskIds = tasksEnabled
    ? conversations.flatMap((ref) => (ref.taskId ? [ref.taskId] : []))
    : [];
  const letterIds = lettersEnabled
    ? conversations.flatMap((ref) => (ref.letterId ? [ref.letterId] : []))
    : [];
  const [taskRows, letterRows] = await Promise.all([
    taskIds.length > 0 ? deps.repo.sourceRefs('task', taskIds) : Promise.resolve([]),
    letterIds.length > 0 ? deps.repo.sourceRefs('letter', letterIds) : Promise.resolve([]),
  ]);

  const context: SearchHitContext = {
    actorId: actor.id,
    query,
    projectNames: new Map(projectRefs.map((ref) => [ref.id, ref.name])),
    counterpartyNames: new Map(counterpartyRefs.map((ref) => [ref.id, ref.name])),
    authorNames: new Map(authorRefs.map((ref) => [ref.id, ref.displayName])),
    conversations: conversationMap,
    taskNumbers: new Map(
      taskRows.flatMap((row) =>
        typeof row.payload['number'] === 'number'
          ? [[row.source_id, row.payload['number'] as number] as const]
          : [],
      ),
    ),
    letterNumbers: new Map(
      letterRows.flatMap((row) =>
        typeof row.payload['regNumber'] === 'string'
          ? [[row.source_id, row.payload['regNumber']] as const]
          : [],
      ),
    ),
    kbSpaces,
    fileContexts,
  };
  return rows.map((row) => toSearchHit(row, context));
}

/** Типы сущностей, возвращаемые в подсказках `++`/`@@` и окна «Ссылка» (#1395). */
export const MENTION_SUGGESTION_KINDS: readonly EntityMentionKind[] = [
  'task',
  'letter',
  'project',
  'project_node',
];

/** Группирует гидрированные хиты подсказок `++`/`@@` по типу сущности (#1395). */
export function groupMentionSuggestionHits(
  hits: readonly SearchResponse['items'][number][],
): MentionSuggestionsResponse['groups'] {
  const groups: MentionSuggestionsResponse['groups'] = {
    task: [],
    letter: [],
    project: [],
    project_node: [],
  };
  for (const hit of hits) {
    if (hit.type === 'task') groups.task.push(hit as SearchTaskHit);
    else if (hit.type === 'letter') groups.letter.push(hit as SearchLetterHit);
    else if (hit.type === 'project') groups.project.push(hit as SearchProjectHit);
    else if (hit.type === 'project_node') groups.project_node.push(hit as SearchProjectNodeHit);
  }
  return groups;
}

/** Разбирает границу `from`: точный ISO-момент или начало UTC-дня `YYYY-MM-DD` (#1264). */
export function parseSearchFrom(raw: string): Date {
  return raw.includes('T') ? new Date(raw) : new Date(`${raw}T00:00:00.000Z`);
}

/** Разбирает верхнюю границу `to`: точный ISO-момент или конец UTC-дня `YYYY-MM-DD` включительно (#1264). */
export function parseSearchToExclusive(raw: string): Date {
  if (raw.includes('T')) return new Date(raw);
  const date = new Date(`${raw}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + 1);
  return date;
}
