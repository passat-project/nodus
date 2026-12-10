import {
  Inject,
  Injectable,
  Optional,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';

import {
  AI_SEARCH_PRIORITY_GATE,
  AI_SEARCH_TIMEOUTS,
  type AiSearchPriorityGatePort,
  type AiSearchTimeouts,
} from '../../../core/ports/ai-search-priority-gate.port.js';
import {
  EMBEDDING_PROVIDER,
  type EmbeddingProvider,
} from '../../../core/ports/embedding-provider.port.js';
import {
  RERANKER_PROVIDER,
  type RerankerProvider,
} from '../../../core/ports/reranker-provider.port.js';
import { ALL_TOOLS } from './catalog.js';
import { searchCatalog } from './retrieval.js';
import type { AssistantToolDefinition } from './tool-definition.js';
import {
  combineTimeoutSignal,
  dotProduct,
  formatToolForEmbedding,
  formatToolForRerank,
  fuseToolRrf,
  hashToolText,
} from './tool-embedding-text.js';

/** Специализированная инструкция Qwen3-Embedding для подбора инструментов API по намерению сотрудника (#1386). */
export const TOOL_SEARCH_QUERY_INSTRUCTION =
  'Instruct: Given a user request or task in Russian or English, retrieve the most relevant corporate portal API tools to inspect or modify data\nQuery: ';

/** Константа Reciprocal Rank Fusion (стандартное k = 60, согласовано с SearchSemanticService). */
const RRF_K = 60;
/** Сколько кандидатов берётся из каждой ноги (лексика + векторы) до слияния RRF. */
const HYBRID_LEG_TOP_K = 20;
/** Сколько лучших RRF-кандидатов отправляется в кросс-энкодер `bge-reranker-v2-m3`. */
const RERANK_TOP_N = 15;
/** Дефолтный спокойный интерактивный таймаут эмбеддинга запроса (мс, #1386). */
const DEFAULT_EMBED_TIMEOUT_MS = 5_000;
/** Дефолтный спокойный интерактивный таймаут кросс-энкодера (мс, #1386). */
const DEFAULT_RERANK_TIMEOUT_MS = 6_000;
/** Пауза между повторными попытками фонового прогрева при недоступном сервисе эмбеддингов (мс). */
const WARMUP_RETRY_COOLDOWN_MS = 30_000;
/** Потолок LRU-кэша векторов динамических внешних MCP-инструментов. */
const MAX_EXTERNAL_VECTOR_CACHE = 256;
/** Потолок новых внешних MCP-инструментов, доэмбеддиваемых за один вызов `tools.search`. */
const MAX_EXTERNAL_EMBED_PER_CALL = 16;
/** Лимит одновременных GPU-поисков инструментов на процесс (защита живого Ctrl+K от перегрузки). */
const MAX_CONCURRENT_TOOL_SEMANTIC = 4;
/** Служебные мета-инструменты, которые всегда в фиксированном ядре и не возвращаются в выдаче `tools.search`. */
const META_TOOL_IDS = new Set(['tools.search', 'tools.call']);

/** Режим, в котором фактически отработал поиск инструментов (для телеметрии и диагностики). */
export type ToolSearchMode = 'hybrid' | 'hybrid_no_rerank' | 'lexical' | 'lexical_fallback';

/** Результат гибридного поиска инструментов. */
export interface ToolSearchOutcome {
  tools: AssistantToolDefinition[];
  mode: ToolSearchMode;
}

/**
 * Локальный гибридный семантический поиск по каталогу инструментов ассистента (#1386):
 * 1. При старте приложения в фоне (`BACKGROUND`, через `waitForBackgroundTurn`) векторизует
 *    богатые описания всех встроенных инструментов `Qwen3-Embedding-4B` и кэширует их в памяти.
 * 2. На вызове `tools.search(query)`:
 *    - лексический скорер `retrieval.ts` (top-20, < 2 мс);
 *    - векторный поиск по косинусной близости (`Qwen3-Embedding-4B`, top-20);
 *    - слияние RRF (`k = 60`) → top-15;
 *    - переранжирование кросс-энкодером `bge-reranker-v2-m3` по полному описанию с `whenNotToUse`.
 * 3. Весь GPU-конвейер идёт под `AiSearchPriorityGatePort` с приоритетом `'assistant'`
 *    (уступает живому `Ctrl+K`, строго обгоняет фоновую индексацию) и спокойными таймаутами 5–6 с.
 * 4. Лексический fallback `retrieval.ts` срабатывает ТОЛЬКО если AI-поиск выключен в среде
 *    (`SEARCH_SEMANTIC_ENABLED=false`) или локальный GPU-сервис недоступен/упал.
 */
@Injectable()
export class ToolSemanticSearchService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly builtinVectors = new Map<string, Float32Array>();
  private readonly externalVectors = new Map<string, { hash: string; vector: Float32Array }>();
  private catalogHash: string | null = null;
  private warmupPromise: Promise<void> | null = null;
  private lastWarmupFailureAt = 0;
  private activeSearches = 0;
  private readonly destroyController = new AbortController();

  constructor(
    @Optional() @Inject(EMBEDDING_PROVIDER) private readonly embeddings?: EmbeddingProvider,
    @Optional() @Inject(RERANKER_PROVIDER) private readonly reranker?: RerankerProvider,
    @Optional()
    @Inject(AI_SEARCH_PRIORITY_GATE)
    private readonly priorityGate?: AiSearchPriorityGatePort,
    @Optional() @Inject(AI_SEARCH_TIMEOUTS) private readonly timeouts?: AiSearchTimeouts,
    @Optional() private readonly logger?: PinoLogger,
  ) {
    this.logger?.setContext(ToolSemanticSearchService.name);
  }

  /** Неблокирующий фоновый прогрев векторов каталога инструментов при запуске API. */
  onApplicationBootstrap(): void {
    if (!this.embeddings?.isAvailable()) return;
    void this.ensureCatalogWarmedUp().catch((error: unknown) => {
      if (!this.destroyController.signal.aborted) {
        this.logger?.warn(
          { err: error },
          'Фоновый прогрев векторов каталога инструментов завершился ошибкой (повторим лениво)',
        );
      }
    });
  }

  /** Прерывает фоновый прогрев при остановке модуля. */
  onModuleDestroy(): void {
    this.destroyController.abort();
  }

  /** Признак готовности векторного индекса встроенного каталога (для диагностики и тестов). */
  isIndexReady(): boolean {
    return this.builtinVectors.size > 0;
  }

  /**
   * Ищет наиболее релевантные инструменты из доступного сотруднику каталога `available`
   * (уже отфильтрованного по правам, feature flags и подключённым MCP-серверам).
   */
  async search(
    available: readonly AssistantToolDefinition[],
    query: string,
    limit = 5,
    signal?: AbortSignal,
  ): Promise<ToolSearchOutcome> {
    const searchable = available.filter((tool) => !META_TOOL_IDS.has(tool.id));
    if (searchable.length === 0) return { tools: [], mode: 'lexical' };

    const lexCandidates = searchCatalog(searchable, query, Math.max(HYBRID_LEG_TOP_K, limit));
    if (!this.embeddings?.isAvailable()) {
      return { tools: lexCandidates.slice(0, limit), mode: 'lexical' };
    }

    // Ограничиваем параллелизм GPU-поиска инструментов на процесс (защита живого Ctrl+K).
    if (this.activeSearches >= MAX_CONCURRENT_TOOL_SEMANTIC) {
      this.logger?.warn(
        { activeSearches: this.activeSearches },
        'Превышен лимит параллельных GPU-поисков инструментов — аварийный fallback на лексический скорер',
      );
      return { tools: lexCandidates.slice(0, limit), mode: 'lexical_fallback' };
    }

    this.activeSearches += 1;
    try {
      const embedTimeoutMs = this.timeouts?.embedQueryTimeoutMs ?? DEFAULT_EMBED_TIMEOUT_MS;
      const indexReady = await this.waitForIndexReady(embedTimeoutMs, signal);
      if (!indexReady) {
        return { tools: lexCandidates.slice(0, limit), mode: 'lexical_fallback' };
      }

      const runHybrid = async (): Promise<ToolSearchOutcome> => {
        const embedSignal = combineTimeoutSignal(signal, embedTimeoutMs);
        const queryVector = await this.embeddings!.embedQuery(query, embedSignal, {
          instruction: TOOL_SEARCH_QUERY_INSTRUCTION,
          priority: 'assistant',
        });
        if (signal?.aborted) {
          return { tools: [], mode: 'lexical_fallback' };
        }

        // Доэмбеддим неизвестные внешние MCP-инструменты в пределах интерактивного таймаута и батч-лимита.
        await this.ensureExternalVectors(searchable, combineTimeoutSignal(signal, embedTimeoutMs));

        const vecCandidates = this.rankByCosine(searchable, queryVector, HYBRID_LEG_TOP_K);
        const fused = fuseToolRrf(lexCandidates, vecCandidates, RERANK_TOP_N, RRF_K);
        if (fused.length === 0) {
          return { tools: lexCandidates.slice(0, limit), mode: 'hybrid_no_rerank' };
        }

        if (!this.reranker?.isAvailable() || fused.length <= 1) {
          return {
            tools: fused.slice(0, limit).map((item) => item.tool),
            mode: 'hybrid_no_rerank',
          };
        }

        const rerankTimeoutMs = this.timeouts?.rerankTimeoutMs ?? DEFAULT_RERANK_TIMEOUT_MS;
        const rerankSignal = combineTimeoutSignal(signal, rerankTimeoutMs);
        try {
          const docs = fused.map((item) => formatToolForRerank(item.tool));
          const scores = await this.reranker.rerank(query, docs, rerankSignal);
          if (scores.length !== fused.length) {
            throw new Error(`Reranker returned ${scores.length} scores for ${fused.length} tools`);
          }
          const reranked = fused
            .map((item, idx) => ({
              tool: item.tool,
              rerankScore: scores[idx]!,
              rrfScore: item.rrfScore,
            }))
            .sort((a, b) => b.rerankScore - a.rerankScore || b.rrfScore - a.rrfScore);
          return { tools: reranked.slice(0, limit).map((item) => item.tool), mode: 'hybrid' };
        } catch (error) {
          if (!signal?.aborted) {
            this.logger?.warn(
              { err: error },
              'Реранкер инструментов недоступен — возвращаем RRF-выдачу (эмбеддинг + лексика)',
            );
          }
          return {
            tools: fused.slice(0, limit).map((item) => item.tool),
            mode: 'hybrid_no_rerank',
          };
        }
      };

      return this.priorityGate
        ? await this.priorityGate.runInteractive(runHybrid, {
            priority: 'assistant',
            signal,
            shouldCooldown: () => false,
          })
        : await runHybrid();
    } catch (error) {
      if (!signal?.aborted) {
        this.logger?.warn(
          { err: error },
          'Семантический поиск инструментов недоступен — аварийный fallback на лексический скорер',
        );
      }
      return { tools: lexCandidates.slice(0, limit), mode: 'lexical_fallback' };
    } finally {
      this.activeSearches = Math.max(0, this.activeSearches - 1);
    }
  }

  /**
   * Запускает или переиспользует фоновую векторизацию встроенного каталога `ALL_TOOLS`.
   * Вызов `embedDocuments` автоматически идёт с низшим приоритетом `BACKGROUND` (`waitForBackgroundTurn`).
   */
  async ensureCatalogWarmedUp(): Promise<void> {
    if (!this.embeddings?.isAvailable()) return;
    const targets = ALL_TOOLS.filter((tool) => !META_TOOL_IDS.has(tool.id));
    const texts = targets.map((tool) => formatToolForEmbedding(tool));
    const nextHash = hashToolText(texts.join('\n---\n'));
    if (this.catalogHash === nextHash && this.builtinVectors.size === targets.length) {
      return;
    }
    if (this.warmupPromise) return this.warmupPromise;
    if (
      this.lastWarmupFailureAt > 0 &&
      Date.now() - this.lastWarmupFailureAt < WARMUP_RETRY_COOLDOWN_MS
    ) {
      return;
    }

    const startedAt = Date.now();
    this.warmupPromise = (async () => {
      try {
        const vectors = await this.embeddings!.embedDocuments(texts, this.destroyController.signal);
        if (vectors.length !== targets.length) {
          throw new Error(
            `Embedding count mismatch for tool catalog: got ${vectors.length}, expected ${targets.length}`,
          );
        }
        this.builtinVectors.clear();
        for (let i = 0; i < targets.length; i += 1) {
          this.builtinVectors.set(targets[i]!.id, Float32Array.from(vectors[i]!));
        }
        this.catalogHash = nextHash;
        this.lastWarmupFailureAt = 0;
        this.logger?.info(
          { toolsCount: targets.length, durationMs: Date.now() - startedAt },
          'Векторный индекс каталога инструментов прогрет',
        );
      } catch (error) {
        this.lastWarmupFailureAt = Date.now();
        throw error;
      } finally {
        this.warmupPromise = null;
      }
    })();
    return this.warmupPromise;
  }

  /** Дожидается готовности индекса (в пределах интерактивного таймаута), не зависая при ошибке. */
  private async waitForIndexReady(timeoutMs: number, signal?: AbortSignal): Promise<boolean> {
    if (this.builtinVectors.size > 0) return true;
    const warmup = this.ensureCatalogWarmedUp().catch(() => undefined);
    const waitSignal = combineTimeoutSignal(signal, timeoutMs);
    await Promise.race([
      warmup,
      new Promise<void>((resolve) => {
        if (waitSignal.aborted) {
          resolve();
          return;
        }
        waitSignal.addEventListener('abort', () => resolve(), { once: true });
      }),
    ]);
    return this.builtinVectors.size > 0;
  }

  /** Векторизует неизвестные внешние MCP-инструменты с ограниченным LRU-кэшем в памяти. */
  private async ensureExternalVectors(
    searchable: readonly AssistantToolDefinition[],
    signal?: AbortSignal,
  ): Promise<void> {
    const missing: { tool: AssistantToolDefinition; text: string; hash: string }[] = [];
    for (const tool of searchable) {
      if (this.builtinVectors.has(tool.id)) continue;
      const text = formatToolForEmbedding(tool);
      const hash = hashToolText(text);
      const cached = this.externalVectors.get(tool.id);
      if (cached && cached.hash === hash) continue;
      missing.push({ tool, text, hash });
    }
    if (missing.length === 0 || signal?.aborted) return;
    const batch = missing.slice(0, MAX_EXTERNAL_EMBED_PER_CALL);

    try {
      const vectors = await this.embeddings!.embedDocuments(
        batch.map((item) => item.text),
        signal,
      );
      if (vectors.length !== batch.length) return;
      for (let i = 0; i < batch.length; i += 1) {
        const entry = batch[i]!;
        if (this.externalVectors.size >= MAX_EXTERNAL_VECTOR_CACHE) {
          const oldestKey = this.externalVectors.keys().next().value;
          if (oldestKey !== undefined) this.externalVectors.delete(oldestKey);
        }
        this.externalVectors.set(entry.tool.id, {
          hash: entry.hash,
          vector: Float32Array.from(vectors[i]!),
        });
      }
    } catch {
      // Ошибка доэмбеддинга внешних MCP не ломает поиск: они остаются в лексической ноге.
    }
  }

  /** Ранжирует доступные инструменты по косинусной близости с вектором запроса. */
  private rankByCosine(
    searchable: readonly AssistantToolDefinition[],
    queryVector: readonly number[],
    topK: number,
  ): AssistantToolDefinition[] {
    const scored: { tool: AssistantToolDefinition; score: number }[] = [];
    for (const tool of searchable) {
      const vector = this.builtinVectors.get(tool.id) ?? this.externalVectors.get(tool.id)?.vector;
      if (!vector) continue;
      const score = dotProduct(queryVector, vector);
      if (Number.isFinite(score)) scored.push({ tool, score });
    }
    return scored
      .sort((a, b) => b.score - a.score || a.tool.id.localeCompare(b.tool.id))
      .slice(0, topK)
      .map((item) => item.tool);
  }
}
