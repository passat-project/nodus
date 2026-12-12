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

  it('классифицирует файлы Главной и отчётов и обезличивает personal и секретные project (I8)', async () => {
    const homeRow = {
      fileId: '11111111-1111-4111-8111-111111111111',
      ownerScope: 'home',
      ownerId: 'default',
      title: null,
      section: null,
      projectId: null,
    };
    const reportRow = {
      fileId: '22222222-2222-4222-8222-222222222222',
      ownerScope: 'report',
      ownerId: '33333333-3333-4333-8333-333333333333',
      title: 'Сводка по проектам',
      section: 'shared',
      projectId: null,
    };
    const personalRow = {
      fileId: '44444444-4444-4444-8444-444444444444',
      ownerScope: 'report',
      ownerId: '55555555-5555-4555-8555-555555555555',
      title: 'Секретный личный план',
      section: 'personal',
      projectId: null,
    };
    const secretProjectRow = {
      fileId: '66666666-6666-4666-8666-666666666666',
      ownerScope: 'report',
      ownerId: '77777777-7777-4777-8777-777777777777',
      title: 'Отчёт объекта Х',
      section: 'project',
      projectId: '88888888-8888-4888-8888-888888888888',
    };
    const $queryRaw = vi
      .fn()
      .mockResolvedValue([homeRow, reportRow, personalRow, secretProjectRow]);
    const contributor = new ReportsStorageUsageContributor({ $queryRaw } as never);

    const inspected = await contributor.inspectFileIds([
      homeRow.fileId,
      reportRow.fileId,
      personalRow.fileId,
      secretProjectRow.fileId,
    ]);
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
    expect(inspected.get(personalRow.fileId)).toEqual({
      fileId: personalRow.fileId,
      source: 'report',
      contextId: null,
      contextLabel: 'Личный отчёт',
      locked: false,
      confidential: true,
    });
    expect(inspected.get(secretProjectRow.fileId)).toEqual({
      fileId: secretProjectRow.fileId,
      source: 'report',
      contextId: null,
      contextLabel: 'Проектный отчёт',
      locked: false,
      confidential: true,
    });

    const all = await contributor.collectAll();
    expect(all).toHaveLength(4);
    expect(all[1]?.source).toBe('report');
  });
});
