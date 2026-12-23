import { describe, expect, it, vi } from 'vitest';

import type { PrismaService } from '../../core/database/prisma.service.js';
import type { TransactionClient } from '../../core/database/transaction-runner.js';
import type { ProjectReader } from '../projects/ports/project-reader.port.js';
import { KbStorageUsageContributor } from './storage-usage.provider.js';

/** Строит моки Prisma и опционального ProjectReader для KbStorageUsageContributor. */
function buildContributor(opts?: {
  rows?: Array<Record<string, unknown>>;
  projectStates?: Map<string, { visibility: string }>;
  withoutProjectReader?: boolean;
}) {
  const prisma = {
    $queryRaw: vi.fn(async () => opts?.rows ?? []),
  };
  const projectReader = opts?.withoutProjectReader
    ? undefined
    : ({
        knowledgeStates: vi.fn(async () => opts?.projectStates ?? new Map()),
      } as unknown as ProjectReader);

  const contributor = new KbStorageUsageContributor(
    prisma as unknown as PrismaService,
    projectReader,
  );
  return { contributor, prisma, projectReader };
}

describe('KbStorageUsageContributor', () => {
  it('inspectFileIds возвращает пустую карту для [] и использует переданный tx', async () => {
    const { contributor, prisma } = buildContributor();
    expect(await contributor.inspectFileIds([])).toEqual(new Map());
    expect(prisma.$queryRaw).not.toHaveBeenCalled();

    const tx = {
      $queryRaw: vi.fn(async () => [
        {
          fileId: 'f-1',
          pageId: 'p-1',
          title: 'Регламент',
          pageStatus: 'published',
          spaceKind: 'corporate',
          projectId: null,
          readMode: 'open',
          spaceArchivedAt: null,
          hasHiddenAncestor: false,
        },
      ]),
    } as unknown as TransactionClient;

    const map = await contributor.inspectFileIds(['f-1'], tx);
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
    expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
    expect(map.get('f-1')).toEqual({
      fileId: 'f-1',
      source: 'kb',
      contextId: 'p-1',
      contextLabel: 'Регламент',
      locked: false,
      confidential: false,
    });
  });

  it('корректно классифицирует открытую, ограниченную и черновую статьи БЗ', async () => {
    const { contributor } = buildContributor({
      rows: [
        {
          fileId: 'f-open',
          pageId: 'p-open',
          title: 'Открытая инструкция',
          pageStatus: 'published',
          spaceKind: 'corporate',
          projectId: null,
          readMode: 'open',
          spaceArchivedAt: null,
          hasHiddenAncestor: false,
        },
        {
          fileId: 'f-restricted',
          pageId: 'p-restricted',
          title: 'Закрытый регламент',
          pageStatus: 'published',
          spaceKind: 'corporate',
          projectId: null,
          readMode: 'restricted',
          spaceArchivedAt: null,
          hasHiddenAncestor: false,
        },
        {
          fileId: 'f-draft',
          pageId: 'p-draft',
          title: 'Черновик приказа',
          pageStatus: 'draft',
          spaceKind: 'corporate',
          projectId: null,
          readMode: 'open',
          spaceArchivedAt: null,
          hasHiddenAncestor: false,
        },
      ],
    });

    const records = await contributor.collectAll();
    expect(records).toEqual([
      {
        fileId: 'f-open',
        source: 'kb',
        contextId: 'p-open',
        contextLabel: 'Открытая инструкция',
        locked: false,
        confidential: false,
      },
      {
        fileId: 'f-restricted',
        source: 'kb',
        contextId: null,
        contextLabel: 'Статья Базы знаний',
        locked: false,
        confidential: true,
        privacyDomains: ['restricted_kb'],
      },
      {
        fileId: 'f-draft',
        source: 'kb',
        contextId: null,
        contextLabel: 'Статья Базы знаний',
        locked: false,
        confidential: true,
        privacyDomains: ['restricted_kb'],
      },
    ]);
  });

  it('разделяет открытые и секретные проекты (включая fail-closed без projectReader и при projectId=null)', async () => {
    const projectStates = new Map([
      ['proj-open', { visibility: 'open' }],
      ['proj-secret', { visibility: 'secret' }],
    ]);
    const rows = [
      {
        fileId: 'f-proj-open',
        pageId: 'p-1',
        title: 'Схема открытого проекта',
        pageStatus: 'published',
        spaceKind: 'project',
        projectId: 'proj-open',
        readMode: 'open',
        spaceArchivedAt: null,
        hasHiddenAncestor: false,
      },
      {
        fileId: 'f-proj-secret',
        pageId: 'p-2',
        title: 'Смета секретного проекта',
        pageStatus: 'draft',
        spaceKind: 'project',
        projectId: 'proj-secret',
        readMode: 'restricted',
        spaceArchivedAt: null,
        hasHiddenAncestor: false,
      },
      {
        fileId: 'f-proj-missing',
        pageId: 'p-3',
        title: 'Осиротевшая БЗ проекта',
        pageStatus: 'published',
        spaceKind: 'project',
        projectId: null,
        readMode: 'open',
        spaceArchivedAt: null,
        hasHiddenAncestor: false,
      },
    ];

    const withReader = buildContributor({ rows, projectStates });
    const list = await withReader.contributor.collectAll();
    expect(list[0]).toEqual({
      fileId: 'f-proj-open',
      source: 'kb',
      contextId: 'p-1',
      contextLabel: 'Схема открытого проекта',
      locked: false,
      confidential: false,
    });
    expect(list[1]).toEqual({
      fileId: 'f-proj-secret',
      source: 'kb',
      contextId: null,
      contextLabel: 'Статья Базы знаний',
      locked: false,
      confidential: true,
      privacyDomains: ['secret_project', 'restricted_kb'],
    });
    expect(list[2]).toEqual({
      fileId: 'f-proj-missing',
      source: 'kb',
      contextId: null,
      contextLabel: 'Статья Базы знаний',
      locked: false,
      confidential: true,
      privacyDomains: ['secret_project'],
    });

    const withoutReader = buildContributor({ rows: [rows[0]!], withoutProjectReader: true });
    const failClosed = await withoutReader.contributor.inspectFileIds(['f-proj-open']);
    expect(failClosed.get('f-proj-open')?.privacyDomains).toEqual(['secret_project']);
    expect(failClosed.get('f-proj-open')?.confidential).toBe(true);
  });

  it('inspectFileIds объединяет несколько ссылок на один файл с накоплением privacyDomains', async () => {
    const { contributor } = buildContributor({
      rows: [
        {
          fileId: 'f-shared',
          pageId: 'p-pub',
          title: 'Публичная страница',
          pageStatus: 'published',
          spaceKind: 'corporate',
          projectId: null,
          readMode: 'open',
          spaceArchivedAt: null,
          hasHiddenAncestor: false,
        },
        {
          fileId: 'f-shared',
          pageId: 'p-priv',
          title: 'Закрытая страница',
          pageStatus: 'published',
          spaceKind: 'corporate',
          projectId: null,
          readMode: 'restricted',
          spaceArchivedAt: null,
          hasHiddenAncestor: false,
        },
      ],
    });

    const map = await contributor.inspectFileIds(['f-shared']);
    expect(map.get('f-shared')).toMatchObject({
      fileId: 'f-shared',
      source: 'kb',
      confidential: true,
      privacyDomains: ['restricted_kb'],
    });
  });

  it('относит файлы архивной БЗ и статей со скрытым предком к restricted_kb', async () => {
    const { contributor } = buildContributor({
      rows: [
        {
          fileId: 'f-arch-space',
          pageId: 'p-as',
          title: 'Архивный раздел',
          pageStatus: 'published',
          spaceKind: 'corporate',
          projectId: null,
          readMode: 'open',
          spaceArchivedAt: new Date('2026-12-10T00:00:00.000Z'),
          hasHiddenAncestor: false,
        },
        {
          fileId: 'f-hidden-anc',
          pageId: 'p-ha',
          title: 'Вложенная статья',
          pageStatus: 'published',
          spaceKind: 'corporate',
          projectId: null,
          readMode: 'open',
          spaceArchivedAt: null,
          hasHiddenAncestor: true,
        },
      ],
    });
    const records = await contributor.collectAll();
    expect(records).toEqual([
      {
        fileId: 'f-arch-space',
        source: 'kb',
        contextId: null,
        contextLabel: 'Статья Базы знаний',
        locked: false,
        confidential: true,
        privacyDomains: ['restricted_kb'],
      },
      {
        fileId: 'f-hidden-anc',
        source: 'kb',
        contextId: null,
        contextLabel: 'Статья Базы знаний',
        locked: false,
        confidential: true,
        privacyDomains: ['restricted_kb'],
      },
    ]);
  });
});
