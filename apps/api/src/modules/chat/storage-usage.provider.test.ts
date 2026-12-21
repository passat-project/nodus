import { describe, expect, it, vi } from 'vitest';

import { ChatStorageUsageContributor } from './storage-usage.provider.js';

const F_LETTER = '55000000-0000-4000-8000-000000000011';
const F_TASK = '55000000-0000-4000-8000-000000000012';
const F_PROJ = '55000000-0000-4000-8000-000000000013';
const F_DIRECT = '55000000-0000-4000-8000-000000000014';
const F_NEWS = '55000000-0000-4000-8000-000000000015';

describe('ChatStorageUsageContributor (#1238, ADR-0050)', () => {
  it('помечает confidential=true вложения конфиденциальных писем, задач и секретных проектов', async () => {
    const attRows = [
      {
        fileId: F_LETTER,
        conversationId: 'c-1',
        type: 'letter',
        title: 'Секретное письмо',
        letterId: 'l-secret',
        taskId: null,
        projectId: null,
        userMin: null,
        userMax: null,
      },
      {
        fileId: F_TASK,
        conversationId: 'c-2',
        type: 'task',
        title: 'Секретная задача',
        letterId: null,
        taskId: 't-secret',
        projectId: null,
        userMin: null,
        userMax: null,
      },
      {
        fileId: F_PROJ,
        conversationId: 'c-3',
        type: 'project_channel',
        title: 'Секретный проект',
        letterId: null,
        taskId: null,
        projectId: 'p-secret',
        userMin: null,
        userMax: null,
      },
      {
        fileId: F_DIRECT,
        conversationId: 'c-4',
        type: 'direct',
        title: null,
        letterId: null,
        taskId: null,
        projectId: null,
        userMin: 'u-1',
        userMax: 'u-2',
      },
      {
        fileId: F_NEWS,
        conversationId: 'c-5',
        type: 'project_channel',
        title: 'Новости компании',
        letterId: null,
        taskId: null,
        projectId: null,
        userMin: null,
        userMax: null,
      },
    ];

    let queryIdx = 0;
    const prisma = {
      $queryRaw: vi.fn(async () => {
        queryIdx += 1;
        return queryIdx === 1 ? attRows : [];
      }),
    };
    const letterChat = {
      textDeniedLetterIds: vi.fn(async () => new Set(['l-secret'])),
    };
    const taskChat = {
      confidentialTaskIds: vi.fn(async () => new Set(['t-secret'])),
    };
    const projectReader = {
      knowledgeStates: vi.fn(
        async () => new Map([['p-secret', { status: 'active', visibility: 'secret', name: 'P' }]]),
      ),
    };

    const provider = new ChatStorageUsageContributor(
      prisma as never,
      {} as never,
      letterChat as never,
      taskChat as never,
      projectReader as never,
    );

    const map = await provider.inspectFileIds([F_LETTER, F_TASK, F_PROJ, F_DIRECT, F_NEWS]);
    expect(map.get(F_LETTER)?.confidential).toBe(true);
    expect(map.get(F_TASK)?.confidential).toBe(true);
    expect(map.get(F_PROJ)?.confidential).toBe(true);
    expect(map.get(F_PROJ)?.source).toBe('project');
    expect(map.get(F_DIRECT)?.confidential).toBe(false);
    expect(map.get(F_DIRECT)?.contextLabel).toBe('Личный чат');
    // Общий канал без projectId классифицируется как «Группы и каналы», а не «Проекты».
    expect(map.get(F_NEWS)?.source).toBe('group_chat');
    expect(map.get(F_NEWS)?.contextLabel).toBe('Новости компании');
  });

  it('через letterPrivacyStates помечает незарегистрированное письмо (letter_confidential) и письмо секретного проекта (secret_project)', async () => {
    const fDraft = '55000000-0000-4000-8000-000000000021';
    const fSecretProj = '55000000-0000-4000-8000-000000000022';
    const fOpenProj = '55000000-0000-4000-8000-000000000023';
    const attRows = [
      {
        fileId: fDraft,
        conversationId: 'c-1',
        type: 'letter',
        title: 'Черновик',
        letterId: 'l-draft',
        taskId: null,
        projectId: null,
        userMin: null,
        userMax: null,
        deletedMessage: false,
      },
      {
        fileId: fSecretProj,
        conversationId: 'c-2',
        type: 'letter',
        title: 'Секретный проект',
        letterId: 'l-sec-proj',
        taskId: null,
        projectId: null,
        userMin: null,
        userMax: null,
        deletedMessage: false,
      },
      {
        fileId: fOpenProj,
        conversationId: 'c-3',
        type: 'letter',
        title: 'Открытое',
        letterId: 'l-open',
        taskId: null,
        projectId: null,
        userMin: null,
        userMax: null,
        deletedMessage: false,
      },
    ];

    let queryIdx = 0;
    const prisma = {
      $queryRaw: vi.fn(async () => {
        queryIdx += 1;
        return queryIdx === 1 ? attRows : [];
      }),
    };
    const letterChat = {
      letterPrivacyStates: vi.fn(
        async () =>
          new Map([
            [
              'l-draft',
              { confidential: false, registeredAt: null, deletedAt: null, projectId: null },
            ],
            [
              'l-sec-proj',
              {
                confidential: false,
                registeredAt: new Date('2026-12-01T00:00:00Z'),
                deletedAt: null,
                projectId: 'p-secret',
              },
            ],
            [
              'l-open',
              {
                confidential: false,
                registeredAt: new Date('2026-12-01T00:00:00Z'),
                deletedAt: null,
                projectId: 'p-open',
              },
            ],
          ]),
      ),
    };
    const projectReader = {
      knowledgeStates: vi.fn(
        async () =>
          new Map([
            ['p-secret', { status: 'active', visibility: 'secret', name: 'Секрет' }],
            ['p-open', { status: 'active', visibility: 'open', name: 'Открытый' }],
          ]),
      ),
    };

    const provider = new ChatStorageUsageContributor(
      prisma as never,
      {} as never,
      letterChat as never,
      undefined,
      projectReader as never,
    );

    const map = await provider.inspectFileIds([fDraft, fSecretProj, fOpenProj]);
    expect(map.get(fDraft)).toMatchObject({
      confidential: true,
      privacyDomains: ['letter_confidential'],
    });
    expect(map.get(fSecretProj)).toMatchObject({
      confidential: true,
      privacyDomains: ['secret_project'],
    });
    expect(map.get(fOpenProj)?.confidential).toBe(false);
    expect(map.get(fOpenProj)?.privacyDomains).toBeUndefined();
  });
});
