import type { RerankerProvider } from '../ports/reranker-provider.port.js';

/** Заглушка `RerankerProvider`, когда `SEARCH_SEMANTIC_ENABLED=false` (I10, #1251). */
export class NoopRerankerProvider implements RerankerProvider {
  constructor(private readonly model = 'disabled') {}

  isAvailable(): boolean {
    return false;
  }

  modelName(): string {
    return this.model;
  }

  rerank(): Promise<number[]> {
    return Promise.reject(
      new Error('Reranker provider is disabled (SEARCH_SEMANTIC_ENABLED=false)'),
    );
  }
}
