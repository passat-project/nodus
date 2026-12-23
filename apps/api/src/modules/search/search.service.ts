import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  ErrorCode,
  SEARCH_LIMITS,
  type AuthUser,
  type MentionSuggestionsResponse,
  type SearchMode,
  type SearchRequest,
  type SearchResponse,
  type SearchSourceType,
} from '@nodus/contracts';

import { DomainException } from '../../core/errors/domain-exception.js';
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
import {
  SearchAnalyticsRepository,
  type SearchAnalyticsHint,
} from './search-analytics.repository.js';
import { decodeSearchCursor, encodeSearchCursor } from './search-cursor.js';
import {
  groupMentionSuggestionHits,
  hydrateSearchHits,
  MENTION_SUGGESTION_KINDS,
  parseSearchFrom,
  parseSearchToExclusive,
} from './search-hits-hydrator.helper.js';
import { sumFacetCounts, trySearchLayoutFallback } from './search-layout-fallback.helper.js';
import {
  SearchRepository,
  type SearchResultPage,
  type SearchResultRow,
} from './search.repository.js';
import { SearchSemanticService } from './search-semantic.service.js';
import type { SearchSqlParams } from './search-query.sql.js';
import { likePrefixPattern, digitsOf } from './search-text.js';
import { SearchVisibilityService } from './search-visibility.service.js';

/** TTL проверки «проекция пуста» (#952 Р15): сигнал «бэкфилл не прогнан»,
 *  а не «ничего не найдено»; рестарт/бэкфилл подхватываются за минуту. */
const INDEX_EMPTY_TTL_MS = 60_000;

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
          // Проверяем сумму фасетов по всем доступным типам, чтобы клик по пустой вкладке типа
          // при ненулевых других вкладках не ломал фасеты и не запускал лишний SQL-fallback (#1807).
          const semanticTotalAllTypes = enabledTypes.reduce(
            (sum, type) => sum + (semanticOutcome.facetCounts[type] ?? 0),
            0,
          );
          if (semanticTotalAllTypes === 0) {
            const fallback = await trySearchLayoutFallback(
              { repo: this.repo, counterparties: this.counterparties },
              baseSqlParams,
              needCounterparties,
              signal,
            );
            if (fallback) {
              return this.finishInstantPage(actor, request, startedAt, {
                page: fallback.page,
                counts: fallback.counts,
                enabledTypes,
                types,
                effectiveQuery: fallback.correctedQuery,
                correctedQuery: fallback.correctedQuery,
                semanticAvailable,
                degradedToInstant: false,
              });
            }
          }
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

    // При деградации semantic → instant сбрасываем семантический курсор (шкалы скоринга несовместимы, #1264).
    const instantParams = degradedToInstant ? { ...baseSqlParams, cursor: null } : baseSqlParams;

    // В `mode=instant` (и при fallback на него) стоп-словный запрос сначала проверяет альтернативную
    // раскладку (например, `по`/`на` → `gj`/`yf`), и только при пустой выдаче отдаёт `hint: 'stopwords'`.
    const hasTerms = instantHasTerms ?? (await this.repo.hasSearchTerms(request.q));
    if (!hasTerms) {
      const fallback = await trySearchLayoutFallback(
        { repo: this.repo, counterparties: this.counterparties },
        instantParams,
        needCounterparties,
        signal,
      );
      if (fallback) {
        return this.finishInstantPage(actor, request, startedAt, {
          page: fallback.page,
          counts: fallback.counts,
          enabledTypes,
          types,
          effectiveQuery: fallback.correctedQuery,
          correctedQuery: fallback.correctedQuery,
          semanticAvailable,
          degradedToInstant,
        });
      }
      return this.finish(actor, request, startedAt, {
        ...emptyBase,
        hint: 'stopwords',
        mode: 'instant',
        ...(degradedToInstant ? { degradedToInstant: true } : {}),
      });
    }

    let page: SearchResultPage;
    try {
      page = await this.repo.search(instantParams);
    } catch (error) {
      // Фиксируем `SEARCH_TIMEOUT` в `search_queries` с `hint = 'timeout'` (best-effort) до проброса 504 (#1774).
      if (error instanceof DomainException && error.code === ErrorCode.SEARCH_TIMEOUT) {
        this.analytics.record(actor, request, {
          total: 0,
          tookMs: Math.max(0, Date.now() - startedAt),
          hint: 'timeout',
          mode: 'instant',
        });
      }
      throw error;
    }
    let counts = new Map(page.counts.map((row) => [row.source_type, row.cnt]));
    let effectiveQuery = request.q;
    let correctedQuery: string | undefined;

    // Fallback раскладки запускается только когда по ВСЕМ доступным типам 0 совпадений,
    // чтобы клик по пустой вкладке типа не ломал ненулевые фасеты остальных вкладок (#1807).
    if (sumFacetCounts(counts, enabledTypes) === 0) {
      const fallback = await trySearchLayoutFallback(
        { repo: this.repo, counterparties: this.counterparties },
        instantParams,
        needCounterparties,
        signal,
      );
      if (fallback) {
        page = fallback.page;
        counts = fallback.counts;
        effectiveQuery = fallback.correctedQuery;
        correctedQuery = fallback.correctedQuery;
      }
    }

    return this.finishInstantPage(actor, request, startedAt, {
      page,
      counts,
      enabledTypes,
      types,
      effectiveQuery,
      correctedQuery,
      semanticAvailable,
      degradedToInstant,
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
    const empty = (): MentionSuggestionsResponse => ({ groups: groupMentionSuggestionHits([]) });
    const vis = await this.visibility.build(actor);
    const enabledMentionTypes = MENTION_SUGGESTION_KINDS.filter((kind) =>
      vis.enabledTypes.includes(kind),
    );
    if (enabledMentionTypes.length === 0) return empty();

    const visibleProjectIds = projectId
      ? (vis.visibleProjectIds ?? (await this.projects.viewScopeFor(actor)).visibleProjectIds)
      : [];
    const effectiveProjectId =
      projectId && visibleProjectIds.includes(projectId) ? projectId : null;
    if (onlyProject && projectId && !effectiveProjectId) return empty();

    const rows = await this.repo.findMentionSuggestions({
      visibility: vis.sql,
      enabledTypes: enabledMentionTypes,
      projectId: effectiveProjectId,
      onlyProject: Boolean(onlyProject && effectiveProjectId),
    });
    if (rows.length === 0) return empty();
    return {
      groups: groupMentionSuggestionHits(await this.toHits(actor, rows, '', enabledMentionTypes)),
    };
  }

  /** Собирает ответ `instant`-выдачи (основной или после автосмены раскладки) и пишет аналитику. */
  private async finishInstantPage(
    actor: AuthUser,
    request: SearchRequest,
    startedAt: number,
    args: {
      page: SearchResultPage;
      counts: ReadonlyMap<SearchSourceType, number>;
      enabledTypes: readonly SearchSourceType[];
      types: readonly SearchSourceType[];
      effectiveQuery: string;
      correctedQuery?: string;
      semanticAvailable: boolean;
      degradedToInstant: boolean;
    },
  ): Promise<SearchResponse> {
    const matched = sumFacetCounts(args.counts, args.types);
    const rows = args.page.rows.slice(0, request.limit);
    const items = await this.toHits(actor, rows, args.effectiveQuery, args.enabledTypes);

    return this.finish(
      actor,
      request,
      startedAt,
      {
        items,
        nextCursor:
          args.page.rows.length > request.limit && rows.length > 0
            ? encodeSearchCursor(rows[rows.length - 1]!, request.sort)
            : null,
        total: Math.min(matched, SEARCH_LIMITS.totalCap),
        totalCapped: matched > SEARCH_LIMITS.totalCap,
        facets: {
          types: Object.fromEntries(
            args.enabledTypes.map((type) => [type, args.counts.get(type) ?? 0]),
          ),
        },
        hint: null,
        mode: 'instant',
        semanticAvailable: args.semanticAvailable,
        ...(args.degradedToInstant ? { degradedToInstant: true } : {}),
        ...(args.correctedQuery ? { correctedQuery: args.correctedQuery } : {}),
      },
      args.correctedQuery ? 'layout_switched' : undefined,
    );
  }

  /** Ответ + best-effort аналитика (сбой записи не ломает выдачу, Р13). */
  private finish(
    actor: AuthUser,
    request: SearchRequest,
    startedAt: number,
    response: Omit<SearchResponse, 'tookMs'>,
    analyticsHint?: SearchAnalyticsHint | null,
  ): SearchResponse {
    const result: SearchResponse = { ...response, tookMs: Date.now() - startedAt };
    this.analytics.record(actor, request, {
      ...result,
      hint: analyticsHint !== undefined ? analyticsHint : result.hint,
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
