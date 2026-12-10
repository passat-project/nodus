import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { AiSearchPriorityGate } from '../../../core/ai-search/ai-search-priority.gate.js';
import type { EmbeddingProvider } from '../../../core/ports/embedding-provider.port.js';
import type { RerankerProvider } from '../../../core/ports/reranker-provider.port.js';
import { ALL_TOOLS } from './catalog.js';
import { defineTool, type AssistantToolDefinition } from './tool-definition.js';
import {
  compactToolJsonSchema,
  formatFoundToolForModel,
  formatToolForEmbedding,
  formatToolForRerank,
} from './tool-embedding-text.js';
import {
  TOOL_SEARCH_QUERY_INSTRUCTION,
  ToolSemanticSearchService,
} from './tool-semantic-search.service.js';

/** Создаёт детерминированный единичный вектор заданного направления для тестов косинусной близости. */
function unitVec(axis: number, dim = 4): number[] {
  const vec = new Array<number>(dim).fill(0);
  vec[axis % dim] = 1;
  return vec;
}

describe('formatToolForEmbedding / formatToolForRerank / formatFoundToolForModel (#1386)', () => {
  const sample = ALL_TOOLS.find((tool) => tool.id === 'tasks.log_time')!;

  it('включает богатое описание для эмбеддинга, но исключает whenNotToUse (отрицания искажают вектор)', () => {
    const text = formatToolForEmbedding(sample);
    expect(text).toContain('tasks.log_time');
    expect(text).toContain(sample.title);
    expect(text).toContain(sample.why!);
    expect(text).toContain(sample.whenToUse!);
    expect(text).toContain('Параметры:');
    expect(text).not.toContain('Когда НЕ использовать:');
  });

  it('добавляет whenNotToUse для кросс-энкодера bge-reranker-v2-m3', () => {
    const text = formatToolForRerank(sample);
    expect(text).toContain('Когда НЕ использовать:');
    expect(text).toContain(sample.whenNotToUse!);
  });

  it('форматирует найденный инструмент в tool_result с компактной JSON-схемой и пометкой вызова', () => {
    const schema = compactToolJsonSchema(sample);
    expect(schema).not.toHaveProperty('$schema');
    expect(schema).toHaveProperty('type', 'object');

    const block = formatFoundToolForModel(sample, 0, false);
    expect(block).toContain('1. tasks.log_time');
    expect(block).toContain('вызов через tools.call');
    expect(block).toContain('Аргументы (JSON Schema):');
    expect(block).toContain('Пример аргументов:');

    const nativeBlock = formatFoundToolForModel(sample, 1, true);
    expect(nativeBlock).toContain('базовый — можно вызывать напрямую');
  });
});

describe('ToolSemanticSearchService (#1386)', () => {
  it('делает мгновенный лексический fallback, если AI-поиск выключен (SEARCH_SEMANTIC_ENABLED=false)', async () => {
    const embeddings: EmbeddingProvider = {
      isAvailable: () => false,
      modelName: () => 'disabled',
      dimensions: () => 4,
      embedDocuments: vi.fn(),
      embedQuery: vi.fn(),
    };
    const reranker: RerankerProvider = {
      isAvailable: () => false,
      modelName: () => 'disabled',
      rerank: vi.fn(),
    };

    const service = new ToolSemanticSearchService(embeddings, reranker);
    const outcome = await service.search(ALL_TOOLS, 'записать трудозатраты по задаче', 5);

    expect(outcome.mode).toBe('lexical');
    expect(outcome.tools.map((tool) => tool.id)).toContain('tasks.log_time');
    expect(embeddings.embedDocuments).not.toHaveBeenCalled();
    expect(embeddings.embedQuery).not.toHaveBeenCalled();
    expect(reranker.rerank).not.toHaveBeenCalled();
  });

  it('выполняет гибридный поиск (Qwen3-Embedding + RRF + bge-reranker) с приоритетом assistant и кастомной инструкцией', async () => {
    const gate = new AiSearchPriorityGate(2_000);
    const runSpy = vi.spyOn(gate, 'runInteractive');

    // Для tasks.log_time отдаём вектор по оси 0, для остальных — по оси 1.
    const embeddings: EmbeddingProvider = {
      isAvailable: () => true,
      modelName: () => 'Qwen3-Embedding-4B',
      dimensions: () => 4,
      embedDocuments: vi.fn(async (texts: readonly string[]) =>
        texts.map((text) => (text.includes('tasks.log_time') ? unitVec(0) : unitVec(1))),
      ),
      embedQuery: vi.fn(async () => unitVec(0)),
    };
    // Реранкер поднимает `tasks.log_time` на первое место, опуская остальные.
    const reranker: RerankerProvider = {
      isAvailable: () => true,
      modelName: () => 'bge-reranker-v2-m3',
      rerank: vi.fn(async (_query: string, docs: readonly string[]) =>
        docs.map((doc) => (doc.includes('tasks.log_time') ? 0.98 : 0.12)),
      ),
    };

    const service = new ToolSemanticSearchService(embeddings, reranker, gate, {
      embedQueryTimeoutMs: 5_000,
      rerankTimeoutMs: 6_000,
    });
    await service.ensureCatalogWarmedUp();
    expect(service.isIndexReady()).toBe(true);

    // Запрос сформулирован косвенно (семантика), без прямого ключевого слова.
    const outcome = await service.search(ALL_TOOLS, 'зафиксировать сколько часов потратил', 5);

    expect(outcome.mode).toBe('hybrid');
    expect(outcome.tools[0]?.id).toBe('tasks.log_time');
    expect(embeddings.embedQuery).toHaveBeenCalledWith(
      'зафиксировать сколько часов потратил',
      expect.any(AbortSignal),
      { instruction: TOOL_SEARCH_QUERY_INSTRUCTION, priority: 'assistant' },
    );
    expect(runSpy).toHaveBeenCalledWith(
      expect.any(Function),
      expect.objectContaining({ priority: 'assistant' }),
    );
    expect(reranker.rerank).toHaveBeenCalledTimes(1);
    // Векторный индекс закэширован: повторный поиск не переэмбеддит 95 описаний.
    await service.search(ALL_TOOLS, 'ещё запрос', 3);
    expect(embeddings.embedDocuments).toHaveBeenCalledTimes(1);
    gate.onModuleDestroy();
  });

  it('сохраняет RRF-результат (hybrid_no_rerank), если реранкер упал, и fallback на лексику, если упал embedQuery', async () => {
    const embeddings: EmbeddingProvider = {
      isAvailable: () => true,
      modelName: () => 'Qwen3-Embedding-4B',
      dimensions: () => 4,
      embedDocuments: vi.fn(async (texts: readonly string[]) =>
        texts.map((text) => (text.includes('tasks.log_time') ? unitVec(0) : unitVec(1))),
      ),
      embedQuery: vi.fn(async () => unitVec(0)),
    };
    const failingReranker: RerankerProvider = {
      isAvailable: () => true,
      modelName: () => 'bge-reranker-v2-m3',
      rerank: vi.fn(async () => {
        throw new Error('reranker timeout');
      }),
    };

    const service = new ToolSemanticSearchService(embeddings, failingReranker);
    const noRerank = await service.search(ALL_TOOLS, 'записать трудозатраты по задаче', 5);
    expect(noRerank.mode).toBe('hybrid_no_rerank');
    expect(noRerank.tools.map((t) => t.id)).toContain('tasks.log_time');

    // Теперь роняем embedQuery — сервис обязан безопасно уйти в лексический fallback.
    vi.mocked(embeddings.embedQuery).mockRejectedValueOnce(new Error('embed down'));
    const fallback = await service.search(ALL_TOOLS, 'записать трудозатраты по задаче', 5);
    expect(fallback.mode).toBe('lexical_fallback');
    expect(fallback.tools.map((t) => t.id)).toContain('tasks.log_time');
  });

  it('доэмбеддит динамические внешние MCP-инструменты и исключает служебные tools.search/tools.call', async () => {
    const externalTool: AssistantToolDefinition = defineTool({
      id: 'ext.bim.export_ifc',
      title: 'BIM: экспорт модели IFC',
      description: 'Выгрузить 3D-модель здания в формат IFC из внешнего BIM-сервера.',
      keywords: ['ifc', 'bim', '3d', 'выгрузить'],
      module: 'ext',
      kind: 'read',
      hot: false,
      input: z.record(z.string(), z.unknown()),
      handler: () => ({ text: 'ok' }),
    });

    const embeddings: EmbeddingProvider = {
      isAvailable: () => true,
      modelName: () => 'Qwen3-Embedding-4B',
      dimensions: () => 4,
      embedDocuments: vi.fn(async (texts: readonly string[]) =>
        texts.map((text) => (text.includes('ext.bim.export_ifc') ? unitVec(2) : unitVec(1))),
      ),
      embedQuery: vi.fn(async () => unitVec(2)),
    };
    const reranker: RerankerProvider = {
      isAvailable: () => true,
      modelName: () => 'bge-reranker-v2-m3',
      rerank: vi.fn(async (_query: string, docs: readonly string[]) =>
        docs.map((doc) => (doc.includes('ext.bim.export_ifc') ? 0.99 : 0.1)),
      ),
    };

    const service = new ToolSemanticSearchService(embeddings, reranker);
    const outcome = await service.search([...ALL_TOOLS, externalTool], 'экспорт IFC модели', 5);

    expect(outcome.mode).toBe('hybrid');
    expect(outcome.tools[0]?.id).toBe('ext.bim.export_ifc');
    expect(outcome.tools.map((t) => t.id)).not.toContain('tools.search');
    expect(outcome.tools.map((t) => t.id)).not.toContain('tools.call');
  });

  it('не зависает в self-deadlock с реальным AiSearchPriorityGate при доэмбеддинге MCP через waitForBackgroundTurn', async () => {
    const gate = new AiSearchPriorityGate({
      cooldownMs: 2_000,
      maxAssistantWaitMs: 5_000,
      maxBackgroundWaitMs: 5_000,
    });
    const externalTool: AssistantToolDefinition = defineTool({
      id: 'ext.exa.web_search',
      title: 'Exa: поиск в интернете',
      description: 'Поиск нормативных документов в интернете через Exa MCP.',
      keywords: ['exa', 'интернет', 'веб'],
      module: 'ext',
      kind: 'read',
      hot: false,
      input: z.record(z.string(), z.unknown()),
      handler: () => ({ text: 'ok' }),
    });

    const embeddings: EmbeddingProvider = {
      isAvailable: () => true,
      modelName: () => 'Qwen3-Embedding-4B',
      dimensions: () => 4,
      // Эмулируем реальный HttpOpenAiEmbeddingProvider: embedDocuments вызывает waitForBackgroundTurn.
      embedDocuments: vi.fn(async (texts: readonly string[], signal?: AbortSignal) => {
        await gate.waitForBackgroundTurn(signal);
        return texts.map((text) => (text.includes('ext.exa.web_search') ? unitVec(2) : unitVec(1)));
      }),
      embedQuery: vi.fn(async () => unitVec(2)),
    };
    const reranker: RerankerProvider = {
      isAvailable: () => true,
      modelName: () => 'bge-reranker-v2-m3',
      rerank: vi.fn(async (_q: string, docs: readonly string[]) =>
        docs.map((doc) => (doc.includes('ext.exa.web_search') ? 0.98 : 0.1)),
      ),
    };

    const startedAt = Date.now();
    const service = new ToolSemanticSearchService(embeddings, reranker, gate);
    const outcome = await service.search([...ALL_TOOLS, externalTool], 'найти в интернете', 5);
    const elapsedMs = Date.now() - startedAt;

    expect(outcome.mode).toBe('hybrid');
    expect(outcome.tools[0]?.id).toBe('ext.exa.web_search');
    // Без реентерабельности waitForBackgroundTurn этот тест ждал бы maxBackgroundWaitMs (5000 мс).
    expect(elapsedMs).toBeLessThan(1_000);
    gate.onModuleDestroy();
  });

  it('ограничивает параллелизм GPU-поиска инструментов и мгновенно деградирует 5-й параллельный вызов', async () => {
    let releaseQueries!: () => void;
    const gatePromise = new Promise<void>((resolve) => {
      releaseQueries = resolve;
    });
    const embeddings: EmbeddingProvider = {
      isAvailable: () => true,
      modelName: () => 'Qwen3-Embedding-4B',
      dimensions: () => 4,
      embedDocuments: vi.fn(async (texts: readonly string[]) => texts.map(() => unitVec(0))),
      embedQuery: vi.fn(async () => {
        await gatePromise;
        return unitVec(0);
      }),
    };
    const service = new ToolSemanticSearchService(embeddings);
    await service.ensureCatalogWarmedUp();

    const active = [1, 2, 3, 4].map(() => service.search(ALL_TOOLS, 'создать задачу', 5));
    // 5-й одновременный запрос должен мгновенно уйти в lexical_fallback без ожидания GPU.
    const fifth = await service.search(ALL_TOOLS, 'создать задачу', 5);
    expect(fifth.mode).toBe('lexical_fallback');

    releaseQueries();
    await Promise.all(active);
  });
});
