import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  SEARCH_LIMITS,
  type AuthUser,
  type EntityMentionKind,
  type MentionSuggestionsResponse,
  type SearchLetterHit,
  type SearchMode,
  type SearchProjectHit,
  type SearchProjectNodeHit,
  type SearchRequest,
  type SearchResponse,
  type SearchTaskHit,
} from '@nodus/contracts';

import type { AiSearchInteractivePriority } from '../../core/ports/ai-search-priority-gate.port.js';
import {
  KB_VISIBILITY_READER,
  type KbVisibilityReader,
} from '../../core/ports/kb-visibility.port.js';
import { USER_PROFILE_READER, type UserProfileReader } from '../../core/ports/user-profile.port.js';
import {
  CHAT_MEMBERSHIP_READER,
  type ChatConversationRef,
  type ChatMembershipReader,
} from '../chat/membership-reader.port.js';
import {
  COUNTERPARTY_READER,
  type CounterpartyReader,
} from '../crm/ports/counterparty-reader.port.js';
import { PROJECT_READER, type ProjectReader } from '../projects/ports/project-reader.port.js';
import { SearchAnalyticsRepository } from './search-analytics.repository.js';
import { decodeSearchCursor, encodeSearchCursor } from './search-cursor.js';
import { toSearchHit, type SearchHitContext } from './search-hit.mapper.js';
import type { SearchResultRow } from './search.repository.js';
import { SearchRepository } from './search.repository.js';
import { SearchSemanticService } from './search-semantic.service.js';
import type { SearchSqlParams } from './search-query.sql.js';
import { likePrefixPattern, digitsOf } from './search-text.js';
import { SearchVisibilityService } from './search-visibility.service.js';

/** TTL проверки «проекция пуста» (#952 Р15): сигнал «бэкфилл не прогнан»,
 *  а не «ничего не найдено»; рестарт/бэкфилл подхватываются за минуту. */
const INDEX_EMPTY_TTL_MS = 60_000;

/** Типы сущностей, возвращаемые в подсказках `++`/`@@` и окна «Ссылка» (#1395). */
const MENTION_SUGGESTION_KINDS: readonly EntityMentionKind[] = [
  'task',
  'letter',
  'project',
  'project_node',
];

/**
 * Поиск по порталу (#952): видимость → три ноги → имена → DTO → аналитика.
 * Никаких чтений чужих таблиц: наборы видимости — порты владельцев,
 * подписи бесед — порт чата и СВОЯ проекция (номера задач/писем).
 */
@Injectable()
export class SearchService {
  private indexState: { empty: boolean; expiresAt: number } | null = null;

  constructor(
    private readonly repo: SearchRepository,
    private readonly analytics: SearchAnalyticsRepository,
    private readonly visibility: SearchVisibilityService,
    @Inject(PROJECT_READER) private readonly projects: ProjectReader,
    @Inject(COUNTERPARTY_READER) private readonly counterparties: CounterpartyReader,
    @Inject(USER_PROFILE_READER) private readonly users: UserProfileReader,
    @Inject(CHAT_MEMBERSHIP_READER) private readonly chat: ChatMembershipReader,
    @Inject(KB_VISIBILITY_READER) private readonly kb: KbVisibilityReader,
    @Optional() private readonly semantic?: SearchSemanticService,
  ) {}

  async search(
    actor: AuthUser,
    request: SearchRequest,
    signal?: AbortSignal,
    priority: AiSearchInteractivePriority = 'user',
  ): Promise<SearchResponse> {
    const startedAt = Date.now();
    const semanticAvailable = this.semantic?.isAvailable() ?? false;
    const requestedMode: SearchMode = request.mode ?? 'instant';
    const {
      enabledTypes,
      sql: visibilitySql,
      visibleProjectIds: precomputedVisibleProjectIds,
    } = await this.visibility.build(actor, {
      spaceIds: request.spaceIds,
      conversationId: request.conversationId,
    });
    const types = (request.types ?? enabledTypes).filter((type) => enabledTypes.includes(type));
    // Если `spaceIds` переданы без других типов — сужаем всю выборку до `kb_page` (#1250).
    const restrictToKbSpaces = Boolean(
      request.spaceIds &&
      request.spaceIds.length > 0 &&
      (!request.types || request.types.every((type) => type === 'kb_page')),
    );

    const indexEmpty = await this.isIndexEmpty();
    if (indexEmpty || types.length === 0) {
      return this.finish(actor, request, startedAt, {
        items: [],
        nextCursor: null,
        total: 0,
        totalCapped: false,
        facets: { types: {} },
        hint: indexEmpty ? 'index_empty' : null,
        mode: requestedMode === 'semantic' && semanticAvailable ? 'semantic' : 'instant',
        semanticAvailable,
        ...(requestedMode === 'semantic' && !semanticAvailable ? { degradedToInstant: true } : {}),
      });
    }

    // Фильтр по проекту и буст `boostProjectId` проверяются по visibleProjectIds,
    // чтобы не раскрывать скрытые секретные проекты (аудит SEC-10, #1395).
    const needProjectScope = Boolean(request.projectId || request.boostProjectId);
    const visibleProjectIds = needProjectScope
      ? (precomputedVisibleProjectIds ??
        (await this.projects.viewScopeFor(actor)).visibleProjectIds)
      : [];
    if (request.projectId && !visibleProjectIds.includes(request.projectId)) {
      return this.finish(actor, request, startedAt, {
        items: [],
        nextCursor: null,
        total: 0,
        totalCapped: false,
        facets: {
          types: Object.fromEntries(enabledTypes.map((type) => [type, 0])),
        },
        hint: null,
        mode: requestedMode === 'semantic' && semanticAvailable ? 'semantic' : 'instant',
        semanticAvailable,
        ...(requestedMode === 'semantic' && !semanticAvailable ? { degradedToInstant: true } : {}),
      });
    }
    const effectiveBoostProjectId =
      request.boostProjectId && visibleProjectIds.includes(request.boostProjectId)
        ? request.boostProjectId
        : null;

    const counterpartyIds = await this.counterparties.searchIds(request.q, 20);
    const baseSqlParams: SearchSqlParams = {
      q: request.q,
      likePrefix: likePrefixPattern(request.q),
      digits: digitsOf(request.q),
      actorId: actor.id,
      enabledTypes,
      types,
      visibility: visibilitySql,
      projectId: request.projectId,
      boostProjectId: effectiveBoostProjectId,
      conversationId: request.conversationId,
      restrictToKbSpaces,
      excludeConfidential: request.excludeConfidential === true,
      from: request.from ? parseSearchFrom(request.from) : undefined,
      toExclusive: request.to ? parseSearchToExclusive(request.to) : undefined,
      counterpartyIds,
      sort: request.sort,
      cursor: decodeSearchCursor(request.cursor, request.sort),
      limit: request.limit,
    };

    let degradedToInstant = false;
    if (requestedMode === 'semantic') {
      if (this.semantic && semanticAvailable) {
        const semanticOutcome = await this.semantic.search(baseSqlParams, signal, priority);
        // Клиент закрыл соединение: не тратим БД/порты на fallback и не пишем фантомную аналитику.
        if (signal?.aborted) {
          return {
            items: [],
            nextCursor: null,
            total: 0,
            totalCapped: false,
            facets: { types: {} },
            tookMs: Math.max(0, Date.now() - startedAt),
            hint: null,
            mode: requestedMode,
            semanticAvailable,
          };
        }
        if (!semanticOutcome.degraded) {
          const rows = semanticOutcome.rows.slice(0, request.limit);
          const items = await this.toHits(actor, rows, request.q);
          return this.finish(actor, request, startedAt, {
            items,
            nextCursor:
              semanticOutcome.rows.length > request.limit && rows.length > 0
                ? encodeSearchCursor(rows[rows.length - 1]!, request.sort)
                : null,
            total: Math.min(semanticOutcome.total, SEARCH_LIMITS.totalCap),
            totalCapped: semanticOutcome.total > SEARCH_LIMITS.totalCap,
            facets: { types: semanticOutcome.facetCounts },
            hint: null,
            mode: 'semantic',
            semanticAvailable,
          });
        }
      }
      degradedToInstant = true;
    }

    // В `mode=instant` (и при fallback на него) стоп-словный запрос даёт подсказку вместо пустоты.
    const hasTerms = await this.repo.hasSearchTerms(request.q);
    if (!hasTerms) {
      return this.finish(actor, request, startedAt, {
        items: [],
        nextCursor: null,
        total: 0,
        totalCapped: false,
        facets: { types: {} },
        hint: 'stopwords',
        mode: 'instant',
        semanticAvailable,
        ...(degradedToInstant ? { degradedToInstant: true } : {}),
      });
    }

    // При деградации semantic → instant сбрасываем семантический курсор (шкалы скоринга несовместимы, #1264).
    const instantParams = degradedToInstant ? { ...baseSqlParams, cursor: null } : baseSqlParams;
    const page = await this.repo.search(instantParams);
    const counts = new Map(page.counts.map((row) => [row.source_type, row.cnt]));
    const matched = types.reduce((sum, type) => sum + (counts.get(type) ?? 0), 0);
    const rows = page.rows.slice(0, request.limit);
    const items = await this.toHits(actor, rows, request.q);

    return this.finish(actor, request, startedAt, {
      items,
      nextCursor:
        page.rows.length > request.limit && rows.length > 0
          ? encodeSearchCursor(rows[rows.length - 1]!, request.sort)
          : null,
      total: Math.min(matched, SEARCH_LIMITS.totalCap),
      totalCapped: matched > SEARCH_LIMITS.totalCap,
      facets: {
        types: Object.fromEntries(enabledTypes.map((type) => [type, counts.get(type) ?? 0])),
      },
      hint: null,
      mode: 'instant',
      semanticAvailable,
      ...(degradedToInstant ? { degradedToInstant: true } : {}),
    });
  }

  /**
   * Сгруппированные свежие подсказки (≤ 4 на тип) для поповера `++`/`@@` и окна «Ссылка» (#1395).
   * Невидимый `projectId` молча сбрасывается в `null`, чтобы не создавать оракул существования проекта.
   */
  async mentionSuggestions(
    actor: AuthUser,
    projectId?: string,
  ): Promise<MentionSuggestionsResponse> {
    const groups: MentionSuggestionsResponse['groups'] = {
      task: [],
      letter: [],
      project: [],
      project_node: [],
    };
    const vis = await this.visibility.build(actor);
    const enabledMentionTypes = MENTION_SUGGESTION_KINDS.filter((kind) =>
      vis.enabledTypes.includes(kind),
    );
    if (enabledMentionTypes.length === 0) return { groups };

    const visibleProjectIds = projectId
      ? (vis.visibleProjectIds ?? (await this.projects.viewScopeFor(actor)).visibleProjectIds)
      : [];
    const effectiveProjectId =
      projectId && visibleProjectIds.includes(projectId) ? projectId : null;

    const rows = await this.repo.findMentionSuggestions({
      visibility: vis.sql,
      enabledTypes: enabledMentionTypes,
      projectId: effectiveProjectId,
    });
    if (rows.length === 0) return { groups };

    const hits = await this.toHits(actor, rows, '');
    for (const hit of hits) {
      if (hit.type === 'task') groups.task.push(hit as SearchTaskHit);
      else if (hit.type === 'letter') groups.letter.push(hit as SearchLetterHit);
      else if (hit.type === 'project') groups.project.push(hit as SearchProjectHit);
      else if (hit.type === 'project_node') groups.project_node.push(hit as SearchProjectNodeHit);
    }
    return { groups };
  }

  /** Ответ + best-effort аналитика (сбой записи не ломает выдачу, Р13). */
  private finish(
    actor: AuthUser,
    request: SearchRequest,
    startedAt: number,
    response: Omit<SearchResponse, 'tookMs'>,
  ): SearchResponse {
    const result: SearchResponse = { ...response, tookMs: Date.now() - startedAt };
    this.analytics.record(actor, request, {
      total: result.total,
      tookMs: result.tookMs,
      hint: result.hint,
      mode: result.mode,
    });
    return result;
  }

  private async isIndexEmpty(): Promise<boolean> {
    const now = Date.now();
    if (this.indexState && this.indexState.expiresAt > now) return this.indexState.empty;
    const empty = !(await this.repo.hasDocuments());
    this.indexState = { empty, expiresAt: now + INDEX_EMPTY_TTL_MS };
    return empty;
  }

  /** Имена/подписи — при выдаче, из индекса только id (Р9). */
  private async toHits(
    actor: AuthUser,
    rows: readonly SearchResultRow[],
    query: string,
  ): Promise<SearchResponse['items']> {
    const projectIds = new Set<string>();
    const counterpartyIds = new Set<string>();
    const conversationIds = new Set<string>();
    const authorIds = new Set<string>();
    const kbSpaceIds = new Set<string>();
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
    }

    const [projectRefs, counterpartyRefs, authorRefs, conversations, kbSpaces] = await Promise.all([
      this.projects.refsFor(actor, [...projectIds]),
      this.counterparties.refs([...counterpartyIds]),
      this.users.findRefs([...authorIds]),
      this.chat.conversationRefs([...conversationIds]),
      this.kb.spaceMeta([...kbSpaceIds]),
    ]);
    const conversationMap = new Map<string, ChatConversationRef>(
      conversations.map((ref) => [ref.id, ref]),
    );
    const taskIds = conversations.flatMap((ref) => (ref.taskId ? [ref.taskId] : []));
    const letterIds = conversations.flatMap((ref) => (ref.letterId ? [ref.letterId] : []));
    const [taskRows, letterRows] = await Promise.all([
      this.repo.sourceRefs('task', taskIds),
      this.repo.sourceRefs('letter', letterIds),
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
    };
    return rows.map((row) => toSearchHit(row, context));
  }
}

/** Разбирает границу `from`: точный ISO-момент или начало UTC-дня `YYYY-MM-DD` (#1264). */
function parseSearchFrom(raw: string): Date {
  return raw.includes('T') ? new Date(raw) : new Date(`${raw}T00:00:00.000Z`);
}

/** Разбирает верхнюю границу `to`: точный ISO-момент или конец UTC-дня `YYYY-MM-DD` включительно (#1264). */
function parseSearchToExclusive(raw: string): Date {
  if (raw.includes('T')) return new Date(raw);
  const date = new Date(`${raw}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + 1);
  return date;
}
