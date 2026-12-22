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
  type SearchSourceType,
  type SearchTaskHit,
} from '@nodus/contracts';

import type { AiSearchInteractivePriority } from '../../core/ports/ai-search-priority-gate.port.js';
import {
  KB_VISIBILITY_READER,
  type KbVisibilityReader,
} from '../../core/ports/kb-visibility.port.js';
import { USER_PROFILE_READER, type UserProfileReader } from '../../core/ports/user-profile.port.js';
import { AiPrivacyContext } from '../../core/privacy/ai-privacy-context.js';
import {
  CHAT_MEMBERSHIP_READER,
  type ChatMembershipReader,
} from '../chat/membership-reader.port.js';
import {
  COUNTERPARTY_READER,
  type CounterpartyReader,
} from '../crm/ports/counterparty-reader.port.js';
import { PROJECT_READER, type ProjectReader } from '../projects/ports/project-reader.port.js';
import { SearchAnalyticsRepository } from './search-analytics.repository.js';
import { decodeSearchCursor, encodeSearchCursor } from './search-cursor.js';
import {
  hydrateSearchHits,
  parseSearchFrom,
  parseSearchToExclusive,
} from './search-hits-hydrator.helper.js';
import { SearchRepository, type SearchResultRow } from './search.repository.js';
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
    const needProjectScope = Boolean(request.projectId || request.boostProjectId);
    const restrictToKbSpaces = Boolean(
      request.spaceIds?.length && (!request.types || request.types.every((t) => t === 'kb_page')),
    );
    // Сужение доменов ACL допустимо только при контекстном сужении (`spaceIds`/`conversationId`),
    // чтобы не обнулять `facets.types` остальных вкладок в `mode=instant` (#1431).
    const visTypes: readonly SearchSourceType[] | undefined = restrictToKbSpaces
      ? ['kb_page']
      : request.conversationId
        ? ['message']
        : undefined;
    const [visibility, indexEmpty] = await Promise.all([
      this.visibility.build(actor, {
        types: visTypes,
        needProjectScope,
        spaceIds: request.spaceIds,
        conversationId: request.conversationId,
      }),
      this.isIndexEmpty(),
    ]);
    const { enabledTypes, sql: visibilitySql, visibleProjectIds: precomputedProjects } = visibility;
    const types = (request.types ?? enabledTypes).filter((type) => enabledTypes.includes(type));
    const effectiveMode =
      requestedMode === 'semantic' && semanticAvailable ? 'semantic' : 'instant';
    const emptyBase = {
      items: [],
      nextCursor: null,
      total: 0,
      totalCapped: false,
      facets: { types: {} as Record<string, number> },
      hint: null as SearchResponse['hint'],
      mode: effectiveMode as 'semantic' | 'instant',
      semanticAvailable,
      ...(requestedMode === 'semantic' && !semanticAvailable ? { degradedToInstant: true } : {}),
    };
    if (indexEmpty || types.length === 0) {
      return this.finish(actor, request, startedAt, {
        ...emptyBase,
        hint: indexEmpty ? 'index_empty' : null,
      });
    }
    // Фильтр по проекту и буст `boostProjectId` проверяются по visibleProjectIds (SEC-10, #1395).
    const visibleProjectIds = needProjectScope
      ? (precomputedProjects ?? (await this.projects.viewScopeFor(actor)).visibleProjectIds)
      : [];
    if (request.projectId && !visibleProjectIds.includes(request.projectId)) {
      const zeroFacets = Object.fromEntries(enabledTypes.map((type) => [type, 0]));
      return this.finish(actor, request, startedAt, {
        ...emptyBase,
        facets: { types: zeroFacets },
      });
    }
    const effectiveBoostProjectId =
      request.boostProjectId && visibleProjectIds.includes(request.boostProjectId)
        ? request.boostProjectId
        : null;
    // Контрагенты нужны и для фасетов писем/проектов — пропускаем только при сужении к БЗ/беседе (#1431).
    const needCounterparties =
      !restrictToKbSpaces &&
      !request.conversationId &&
      (enabledTypes.includes('letter') || enabledTypes.includes('project'));
    const effectiveExcludeConfidential =
      request.excludeConfidential === true || AiPrivacyContext.shouldExcludeConfidential();
    const needSecretGuard = effectiveExcludeConfidential || requestedMode === 'semantic';
    const [counterpartyIds, instantHasTerms, secretProjectIds] = await Promise.all([
      needCounterparties ? this.counterparties.searchIds(request.q, 20) : Promise.resolve([]),
      requestedMode === 'instant' ? this.repo.hasSearchTerms(request.q) : Promise.resolve(null),
      needSecretGuard && this.projects.allSecretProjectIds
        ? this.projects.allSecretProjectIds()
        : Promise.resolve<string[]>([]),
    ]);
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
      excludeConfidential: effectiveExcludeConfidential,
      ...(secretProjectIds.length > 0 ? { secretProjectIds } : {}),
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
          return { ...emptyBase, mode: requestedMode, tookMs: Math.max(0, Date.now() - startedAt) };
        }
        if (!semanticOutcome.degraded) {
          const rows = semanticOutcome.rows.slice(0, request.limit);
          const items = await this.toHits(actor, rows, request.q, enabledTypes);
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
    const hasTerms = instantHasTerms ?? (await this.repo.hasSearchTerms(request.q));
    if (!hasTerms) {
      return this.finish(actor, request, startedAt, {
        ...emptyBase,
        hint: 'stopwords',
        mode: 'instant',
        ...(degradedToInstant ? { degradedToInstant: true } : {}),
      });
    }

    // При деградации semantic → instant сбрасываем семантический курсор (шкалы скоринга несовместимы, #1264).
    const instantParams = degradedToInstant ? { ...baseSqlParams, cursor: null } : baseSqlParams;
    const page = await this.repo.search(instantParams);
    const counts = new Map(page.counts.map((row) => [row.source_type, row.cnt]));
    const matched = types.reduce((sum, type) => sum + (counts.get(type) ?? 0), 0);
    const rows = page.rows.slice(0, request.limit);
    const items = await this.toHits(actor, rows, request.q, enabledTypes);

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
   * Невидимый `projectId` молча сбрасывается в `null` (а при `onlyProject=true` даёт пустые группы),
   * чтобы не создавать оракул существования проекта.
   */
  async mentionSuggestions(
    actor: AuthUser,
    projectId?: string,
    onlyProject = false,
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
    if (onlyProject && projectId && !effectiveProjectId) return { groups };

    const rows = await this.repo.findMentionSuggestions({
      visibility: vis.sql,
      enabledTypes: enabledMentionTypes,
      projectId: effectiveProjectId,
      onlyProject: Boolean(onlyProject && effectiveProjectId),
    });
    if (rows.length === 0) return { groups };

    const hits = await this.toHits(actor, rows, '', enabledMentionTypes);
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
    this.analytics.record(actor, request, result);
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
  private toHits(
    actor: AuthUser,
    rows: readonly SearchResultRow[],
    query: string,
    enabledTypes?: readonly SearchSourceType[],
  ): Promise<SearchResponse['items']> {
    return hydrateSearchHits(
      {
        repo: this.repo,
        projects: this.projects,
        counterparties: this.counterparties,
        users: this.users,
        chat: this.chat,
        kb: this.kb,
      },
      actor,
      rows,
      query,
      enabledTypes,
    );
  }
}
