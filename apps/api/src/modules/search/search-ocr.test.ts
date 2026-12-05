import { describe, expect, it, vi } from 'vitest';
import { FILE_EVENTS } from '@nodus/contracts';

import { SearchIndexRunner } from './search-index.handlers.js';
import { SearchIndexService } from './search-index.service.js';

describe('Search OCR: SearchIndexRunner и SearchIndexService.indexByFile (#1246)', () => {
  it('переиндексирует связанные письма по событию file.text_extracted и пропускает при pagesReady=0', async () => {
    const repo = { apply: vi.fn(async () => undefined), remove: vi.fn(async () => undefined) };
    const letterProvider = {
      searchSourceType: 'letter' as const,
      loadByFile: vi.fn(async () => []),
    };
    const registry = {
      get: vi.fn((type: string) => (type === 'letter' ? letterProvider : undefined)),
    };
    const logger = { setContext: vi.fn(), info: vi.fn() };

    const indexService = new SearchIndexService(repo as never, registry as never, logger as never);
    const runner = new SearchIndexRunner(indexService);

    await runner.run({
      id: 'e1',
      type: FILE_EVENTS.TEXT_EXTRACTED,
      actorId: null,
      aggregateType: 'file',
      aggregateId: 'f1',
      payload: { fileId: 'f1', pagesReady: 2 },
      createdAt: new Date().toISOString(),
    });
    expect(letterProvider.loadByFile).toHaveBeenCalledWith('f1');

    letterProvider.loadByFile.mockClear();
    await runner.run({
      id: 'e2',
      type: FILE_EVENTS.TEXT_EXTRACTED,
      actorId: null,
      aggregateType: 'file',
      aggregateId: 'f2',
      payload: { fileId: 'f2', pagesReady: 0 },
      createdAt: new Date().toISOString(),
    });
    expect(letterProvider.loadByFile).not.toHaveBeenCalled();
  });
});
