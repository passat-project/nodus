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
      isPublicShared: false,
    };
    const reportRow = {
      fileId: '22222222-2222-4222-8222-222222222222',
      ownerScope: 'report',
      ownerId: '33333333-3333-4333-8333-333333333333',
      title: 'Сводка по проектам',
      section: 'shared',
      projectId: null,
      isPublicShared: true,
    };
    const personalRow = {
      fileId: '44444444-4444-4444-8444-444444444444',
      ownerScope: 'report',
      ownerId: '55555555-5555-4555-8555-555555555555',
      title: 'Секретный личный план',
      section: 'personal',
      projectId: null,
      isPublicShared: false,
    };
    const secretProjectRow = {
      fileId: '66666666-6666-4666-8666-666666666666',
      ownerScope: 'report',
      ownerId: '77777777-7777-4777-8777-777777777777',
      title: 'Отчёт объекта Х',
      section: 'project',
      projectId: '88888888-8888-4888-8888-888888888888',
      isPublicShared: false,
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
      privacyDomains: ['personal_report'],
    });
    expect(inspected.get(secretProjectRow.fileId)).toEqual({
      fileId: secretProjectRow.fileId,
      source: 'report',
      contextId: null,
      contextLabel: 'Проектный отчёт',
      locked: false,
      confidential: true,
      privacyDomains: ['secret_project'],
    });

    const all = await contributor.collectAll();
    expect(all).toHaveLength(4);
    expect(all[1]?.source).toBe('report');
  });

  it('пробрасывает tx в knowledgeStates, различает open/secret проекты и объединяет confidential через mergeStorageUsage', async () => {
    const sharedFileId = '99999999-9999-4999-8999-999999999999';
    const openProjId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
    const secretProjId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2';
    const tx = {
      $queryRaw: vi.fn().mockResolvedValue([
        {
          fileId: sharedFileId,
          ownerScope: 'report',
          ownerId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1',
          title: 'Личный дубликат',
          section: 'personal',
          projectId: null,
          isPublicShared: false,
        },
        {
          fileId: sharedFileId,
          ownerScope: 'report',
          ownerId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2',
          title: 'Общий дубликат',
          section: 'shared',
          projectId: null,
          isPublicShared: true,
        },
        {
          fileId: 'cccccccc-cccc-4ccc-8ccc-ccccccccccc1',
          ownerScope: 'report',
          ownerId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb3',
          title: 'Отчёт открытого проекта',
          section: 'project',
          projectId: openProjId,
          isPublicShared: false,
        },
        {
          fileId: 'cccccccc-cccc-4ccc-8ccc-ccccccccccc2',
          ownerScope: 'report',
          ownerId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb4',
          title: 'Отчёт секретного проекта',
          section: 'project',
          projectId: secretProjId,
          isPublicShared: false,
        },
      ]),
    };
    const knowledgeStates = vi.fn().mockResolvedValue(
      new Map([
        [openProjId, { status: 'active', visibility: 'open', name: 'Открытый' }],
        [secretProjId, { status: 'active', visibility: 'secret', name: 'Секретный' }],
      ]),
    );
    const contributor = new ReportsStorageUsageContributor(
      { $queryRaw: vi.fn() } as never,
      { knowledgeStates } as never,
    );

    const inspected = await contributor.inspectFileIds(
      [
        sharedFileId,
        'cccccccc-cccc-4ccc-8ccc-ccccccccccc1',
        'cccccccc-cccc-4ccc-8ccc-ccccccccccc2',
      ],
      tx as never,
    );

    expect(knowledgeStates).toHaveBeenCalledWith([openProjId, secretProjId], tx);
    // При привязке файла одновременно к personal и shared флаг confidential обязан остаться true.
    expect(inspected.get(sharedFileId)?.confidential).toBe(true);
    expect(inspected.get('cccccccc-cccc-4ccc-8ccc-ccccccccccc1')).toMatchObject({
      contextId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb3',
      contextLabel: 'Отчёт открытого проекта',
      confidential: false,
    });
    expect(inspected.get('cccccccc-cccc-4ccc-8ccc-ccccccccccc2')).toMatchObject({
      contextId: null,
      contextLabel: 'Проектный отчёт',
      confidential: true,
    });
  });

  it('обезличивает ограниченный shared (без subject_kind=all) и удалённый отчёт fail-closed в personal_report', async () => {
    const restrictedSharedId = 'dddddddd-dddd-4ddd-8ddd-ddddddddddd1';
    const deletedReportId = 'dddddddd-dddd-4ddd-8ddd-ddddddddddd2';
    const $queryRaw = vi.fn().mockResolvedValue([
      {
        fileId: restrictedSharedId,
        ownerScope: 'report',
        ownerId: 'rep-1',
        title: 'Закрытый shared',
        section: 'shared',
        projectId: null,
        isPublicShared: false,
      },
      {
        fileId: deletedReportId,
        ownerScope: 'report',
        ownerId: 'rep-2',
        title: null,
        section: null,
        projectId: null,
        isPublicShared: false,
      },
    ]);
    const contributor = new ReportsStorageUsageContributor({ $queryRaw } as never);
    const list = await contributor.collectAll();
    expect(list).toEqual([
      {
        fileId: restrictedSharedId,
        source: 'report',
        contextId: null,
        contextLabel: 'Отчёт',
        locked: false,
        confidential: true,
        privacyDomains: ['personal_report'],
      },
      {
        fileId: deletedReportId,
        source: 'report',
        contextId: null,
        contextLabel: 'Отчёт',
        locked: false,
        confidential: true,
        privacyDomains: ['personal_report'],
      },
    ]);
  });
});
