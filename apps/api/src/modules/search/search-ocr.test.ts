import { describe, expect, it, vi } from 'vitest';
import { FILE_EVENTS } from '@nodus/contracts';

import { SearchIndexRunner } from './search-index.handlers.js';
import { SearchIndexService } from './search-index.service.js';

describe('Search OCR: SearchIndexRunner и SearchIndexService.indexByFile (#1246, #1250, #1264)', () => {
  it('переиндексирует письма, сообщения чата и статьи БЗ по file.text_extracted (в т.ч. при pagesReady=0)', async () => {
    const repo = { apply: vi.fn(async () => undefined), remove: vi.fn(async () => undefined) };
    const letterProvider = {
      searchSourceType: 'letter' as const,
      loadByFile: vi.fn(async () => []),
    };
    const messageProvider = {
      searchSourceType: 'message' as const,
      loadByFile: vi.fn(async () => []),
    };
    const kbProvider = {
      searchSourceType: 'kb_page' as const,
      loadByFile: vi.fn(async () => []),
    };
    const taskProvider = { searchSourceType: 'task' as const };
    const registry = {
      all: vi.fn(() => [letterProvider, messageProvider, kbProvider, taskProvider]),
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
    expect(messageProvider.loadByFile).toHaveBeenCalledWith('f1');
    expect(kbProvider.loadByFile).toHaveBeenCalledWith('f1');

    // При pagesReady=0 (например, новая версия файла без распознанного текста) индекс
    // также обязан обновиться, чтобы вымести устаревшие чанки прошлой версии (#1264).
    letterProvider.loadByFile.mockClear();
    messageProvider.loadByFile.mockClear();
    kbProvider.loadByFile.mockClear();
    await runner.run({
      id: 'e2',
      type: FILE_EVENTS.TEXT_EXTRACTED,
      actorId: null,
      aggregateType: 'file',
      aggregateId: 'f2',
      payload: { fileId: 'f2', pagesReady: 0 },
      createdAt: new Date().toISOString(),
    });
    expect(letterProvider.loadByFile).toHaveBeenCalledWith('f2');
    expect(messageProvider.loadByFile).toHaveBeenCalledWith('f2');
    expect(kbProvider.loadByFile).toHaveBeenCalledWith('f2');
  });
});
