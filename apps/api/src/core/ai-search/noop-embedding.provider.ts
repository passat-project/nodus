import type { EmbeddingProvider } from '../ports/embedding-provider.port.js';

/** Заглушка `EmbeddingProvider`, когда `SEARCH_SEMANTIC_ENABLED=false` (I10, #1251). */
export class NoopEmbeddingProvider implements EmbeddingProvider {
  constructor(
    private readonly model = 'disabled',
    private readonly dim = 1024,
  ) {}

  isAvailable(): boolean {
    return false;
  }

  modelName(): string {
    return this.model;
  }

  dimensions(): number {
    return this.dim;
  }

  embedDocuments(): Promise<number[][]> {
    return Promise.reject(
      new Error('Embedding provider is disabled (SEARCH_SEMANTIC_ENABLED=false)'),
    );
  }

  embedQuery(): Promise<number[]> {
    return Promise.reject(
      new Error('Embedding provider is disabled (SEARCH_SEMANTIC_ENABLED=false)'),
    );
  }
}
