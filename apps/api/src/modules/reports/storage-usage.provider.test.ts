import { describe, expect, it, vi } from 'vitest';

import { ReportsStorageUsageContributor } from './storage-usage.provider.js';

describe('ReportsStorageUsageContributor', () => {
  it('возвращает пустую карту без запросов при пустом списке fileIds', async () => {
    const $queryRaw = vi.fn();
    const contributor = new ReportsStorageUsageContributor({ $queryRaw } as never);
    const result = await contributor.inspectFileIds([]);
    expect(result.size).toBe(0);
    expect($queryRaw).not.toHaveBeenCalled();
  });

  it('классифицирует файлы Главной и отчётов как источник report с корректными подписями', async () => {
    const homeRow = {
      fileId: '11111111-1111-4111-8111-111111111111',
      ownerScope: 'home',
      ownerId: 'default',
      title: null,
    };
    const reportRow = {
      fileId: '22222222-2222-4222-8222-222222222222',
      ownerScope: 'report',
      ownerId: '33333333-3333-4333-8333-333333333333',
      title: 'Сводка по проектам',
    };
    const $queryRaw = vi.fn().mockResolvedValue([homeRow, reportRow]);
    const contributor = new ReportsStorageUsageContributor({ $queryRaw } as never);

    const inspected = await contributor.inspectFileIds([homeRow.fileId, reportRow.fileId]);
    expect(inspected.get(homeRow.fileId)).toEqual({
      fileId: homeRow.fileId,
      source: 'report',
      contextId: null,
      contextLabel: 'Главная страница',
      locked: false,
      confidential: false,
    });
    expect(inspected.get(reportRow.fileId)).toEqual({
      fileId: reportRow.fileId,
      source: 'report',
      contextId: reportRow.ownerId,
      contextLabel: 'Сводка по проектам',
      locked: false,
      confidential: false,
    });

    const all = await contributor.collectAll();
    expect(all).toHaveLength(2);
    expect(all[1]?.source).toBe('report');
  });
});
