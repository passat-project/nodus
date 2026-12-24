import { Inject, Injectable, Optional } from '@nestjs/common';
import type {
  AuthUser,
  MentionSuggestionsResponse,
  SearchMode,
  SearchRequest,
  SearchResponse,
  SearchSourceType,
} from '@nodus/contracts';

import type { Prisma } from '../../generated/prisma/client.js';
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
import { decodeSearchCursor } from './search-cursor.js';
import {
  groupMentionSuggestionHits,
  hydrateSearchHits,
  MENTION_SUGGESTION_KINDS,
  parseSearchFrom,
  parseSearchToExclusive,
} from './search-hits-hydrator.helper.js';
import { runInstantSearchBranch } from './search-instant.helper.js';
import { SearchRepository, type SearchResultRow } from './search.repository.js';
import { buildEmptySearchBase, runSemanticSearchBranch } from './search-service-semantic.helper.js';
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
    const effectiveExcludeConfidential =
      request.excludeConfidential === true || AiPrivacyContext.shouldExcludeConfidential();
    const needSecretGuard = effectiveExcludeConfidential || requestedMode === 'semantic';
    // Сужение доменов ACL допустимо только при контекстном сужении (`spaceIds`/`conversationId`),
    // чтобы не обнулять `facets.types` остальных вкладок в `mode=instant` (#1431).
    const visTypes: readonly SearchSourceType[] | undefined = restrictToKbSpaces
      ? ['kb_page']
      : request.conversationId
        ? ['message']
        : undefined;
    const secretProjectIds =
      needSecretGuard && this.projects.allSecretProjectIds
        ? await this.projects.allSecretProjectIds()
        : [];
    const [visibility, indexEmpty] = await Promise.all([
      this.visibility.build(actor, {
        types: visTypes,
        needProjectScope,
        projectId: request.projectId,
        spaceIds: request.spaceIds,
        conversationId: request.conversationId,
        secretProjectIds,
        includeNonConfidentialSql: needSecretGuard,
      }),
      this.isIndexEmpty(),
    ]);
    const { enabledTypes, sql: visibilitySql, visibleProjectIds: precomputedProjects } = visibility;
    const types = (request.types ?? enabledTypes).filter((type) => enabledTypes.includes(type));
    const emptyBase = buildEmptySearchBase(requestedMode, semanticAvailable);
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
    const [counterpartyIds, instantHasTerms] = await Promise.all([
      needCounterparties ? this.counterparties.searchIds(request.q, 20) : Promise.resolve([]),
      requestedMode === 'instant' ? this.repo.hasSearchTerms(request.q) : Promise.resolve(null),
    ]);
    const baseSqlParams: SearchSqlParams = {
      q: request.q,
      likePrefix: likePrefixPattern(request.q),
      digits: digitsOf(request.q),
      actorId: actor.id,
      enabledTypes,
      types,
      visibility: visibilitySql,
      ...(visibility.nonConfidentialSql
        ? { nonConfidentialVisibility: visibility.nonConfidentialSql }
        : {}),
      parentVisibility: visibility.parentSql,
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

    const sharedCb = {
      repo: this.repo,
      counterparties: this.counterparties,
      analytics: this.analytics,
      semantic: this.semantic,
      toHits: (
        a: AuthUser,
        r: readonly SearchResultRow[],
        q: string,
        et: readonly SearchSourceType[],
        opts: {
          parentVisibility?: Prisma.Sql;
          projectId?: string;
          excludeConfidential?: boolean;
          secretProjectIds?: readonly string[];
        },
      ) => this.toHits(a, r, q, et, opts),
      finish: (
        a: AuthUser,
        req: SearchRequest,
        s: number,
        res: Omit<SearchResponse, 'tookMs'>,
        h?: SearchAnalyticsHint | null,
      ) => this.finish(a, req, s, res, h),
    };

    let degradedToInstant = false;
    if (requestedMode === 'semantic') {
      const semanticResponse = await runSemanticSearchBranch(sharedCb, {
        actor,
        request,
        startedAt,
        baseSqlParams,
        enabledTypes,
        types,
        semanticAvailable,
        needCounterparties,
        parentVisibility: visibility.parentSql,
        effectiveExcludeConfidential,
        secretProjectIds,
        emptyBase,
        signal,
        priority,
      });
      if (semanticResponse) return semanticResponse;
      degradedToInstant = true;
    }

    // При деградации semantic → instant сбрасываем семантический курсор (шкалы скоринга несовместимы, #1264).
    const instantParams = degradedToInstant ? { ...baseSqlParams, cursor: null } : baseSqlParams;
    return runInstantSearchBranch(sharedCb, {
      actor,
      request,
      startedAt,
      instantParams,
      instantHasTerms,
      enabledTypes,
      types,
      semanticAvailable,
      degradedToInstant,
      needCounterparties,
      parentVisibility: visibility.parentSql,
      effectiveExcludeConfidential,
      secretProjectIds,
      emptyBase,
      signal,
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
    fileContextOpts?: {
      parentVisibility?: Prisma.Sql;
      projectId?: string;
      excludeConfidential?: boolean;
      secretProjectIds?: readonly string[];
    },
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
      fileContextOpts,
    );
  }
}
