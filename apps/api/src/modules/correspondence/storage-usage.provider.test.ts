import { describe, expect, it, vi } from 'vitest';

import type { PrismaService } from '../../core/database/prisma.service.js';
import type { TransactionClient } from '../../core/database/transaction-runner.js';
import type { ProjectReader } from '../projects/ports/project-reader.port.js';
import { CorrespondenceStorageUsageContributor } from './storage-usage.provider.js';

/** Строит моки Prisma и опционального ProjectReader для CorrespondenceStorageUsageContributor. */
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

  const contributor = new CorrespondenceStorageUsageContributor(
    prisma as unknown as PrismaService,
    projectReader,
  );
  return { contributor, prisma, projectReader };
}

describe('CorrespondenceStorageUsageContributor', () => {
  it('inspectFileIds возвращает пустую карту для [] и использует переданный tx', async () => {
    const { contributor, prisma } = buildContributor();
    expect(await contributor.inspectFileIds([])).toEqual(new Map());
    expect(prisma.$queryRaw).not.toHaveBeenCalled();

    const tx = {
      $queryRaw: vi.fn(async () => [
        {
          fileId: 'f-1',
          letterId: 'l-1',
          regNumber: 'ИСХ-15',
          registeredAt: new Date('2026-12-01T10:00:00.000Z'),
          subject: 'Согласование чертежей',
          confidential: false,
          projectId: null,
          deletedAt: null,
        },
      ]),
    } as unknown as TransactionClient;

    const map = await contributor.inspectFileIds(['f-1'], tx);
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
    expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
    expect(map.get('f-1')).toEqual({
      fileId: 'f-1',
      source: 'letter',
      contextId: 'l-1',
      contextLabel: 'Письмо ИСХ-15',
      locked: true,
      confidential: false,
    });
  });

  it('помечает доменом letter_confidential конфиденциальные письма и незарегистрированные черновики/входящие', async () => {
    const { contributor } = buildContributor({
      rows: [
        {
          fileId: 'f-conf',
          letterId: 'l-conf',
          regNumber: 'ВХ-42',
          registeredAt: new Date('2026-12-05T09:00:00.000Z'),
          subject: 'ДСП документ',
          confidential: true,
          projectId: null,
          deletedAt: null,
        },
        {
          fileId: 'f-unreg',
          letterId: 'l-unreg',
          regNumber: null,
          registeredAt: null,
          subject: 'Скрытая тема входящего',
          confidential: false,
          projectId: null,
          deletedAt: null,
        },
        {
          fileId: 'f-long-subj',
          letterId: 'l-long',
          regNumber: null,
          registeredAt: new Date('2026-12-05T09:00:00.000Z'),
          subject: 'Д'.repeat(100),
          confidential: false,
          projectId: null,
          deletedAt: null,
        },
        {
          fileId: 'f-empty-subj',
          letterId: 'l-empty',
          regNumber: null,
          registeredAt: new Date('2026-12-05T09:00:00.000Z'),
          subject: '',
          confidential: false,
          projectId: null,
          deletedAt: null,
        },
      ],
    });

    const list = await contributor.collectAll();
    expect(list[0]).toEqual({
      fileId: 'f-conf',
      source: 'letter',
      contextId: 'l-conf',
      contextLabel: 'Письмо ВХ-42',
      locked: true,
      confidential: true,
      privacyDomains: ['letter_confidential'],
    });
    expect(list[1]).toEqual({
      fileId: 'f-unreg',
      source: 'letter',
      contextId: 'l-unreg',
      contextLabel: 'Письмо',
      locked: true,
      confidential: true,
      privacyDomains: ['letter_confidential'],
    });
    expect(list[2]).toEqual({
      fileId: 'f-long-subj',
      source: 'letter',
      contextId: 'l-long',
      contextLabel: 'Д'.repeat(80),
      locked: true,
      confidential: false,
    });
    expect(list[3]).toEqual({
      fileId: 'f-empty-subj',
      source: 'letter',
      contextId: 'l-empty',
      contextLabel: 'Письмо',
      locked: true,
      confidential: false,
    });
  });

  it('разделяет открытые и секретные проекты (включая fail-closed без projectReader) и объединяет домены', async () => {
    const projectStates = new Map([
      ['proj-open', { visibility: 'open' }],
      ['proj-secret', { visibility: 'secret' }],
    ]);
    const rows = [
      {
        fileId: 'f-open-proj',
        letterId: 'l-1',
        regNumber: 'ИСХ-100',
        registeredAt: new Date('2026-12-06T10:00:00.000Z'),
        subject: 'Открытый проект',
        confidential: false,
        projectId: 'proj-open',
        deletedAt: null,
      },
      {
        fileId: 'f-secret-proj',
        letterId: 'l-2',
        regNumber: null,
        registeredAt: null,
        subject: 'Секретный черновик',
        confidential: false,
        projectId: 'proj-secret',
        deletedAt: null,
      },
      {
        fileId: 'f-unknown-proj',
        letterId: 'l-3',
        regNumber: 'ВХ-101',
        registeredAt: new Date('2026-12-06T10:00:00.000Z'),
        subject: 'Неизвестный проект',
        confidential: false,
        projectId: 'proj-missing',
        deletedAt: null,
      },
    ];

    const withReader = buildContributor({ rows, projectStates });
    const list = await withReader.contributor.collectAll();
    expect(list[0]).toEqual({
      fileId: 'f-open-proj',
      source: 'letter',
      contextId: 'l-1',
      contextLabel: 'Письмо ИСХ-100',
      locked: true,
      confidential: false,
    });
    expect(list[1]).toEqual({
      fileId: 'f-secret-proj',
      source: 'letter',
      contextId: 'l-2',
      contextLabel: 'Письмо',
      locked: true,
      confidential: true,
      privacyDomains: ['letter_confidential', 'secret_project'],
    });
    expect(list[2]).toEqual({
      fileId: 'f-unknown-proj',
      source: 'letter',
      contextId: 'l-3',
      contextLabel: 'Письмо ВХ-101',
      locked: true,
      confidential: true,
      privacyDomains: ['secret_project'],
    });

    const withoutReader = buildContributor({ rows: [rows[0]!], withoutProjectReader: true });
    const map = await withoutReader.contributor.inspectFileIds(['f-open-proj']);
    expect(map.get('f-open-proj')?.privacyDomains).toEqual(['secret_project']);
    expect(map.get('f-open-proj')?.confidential).toBe(true);
  });

  it('inspectFileIds объединяет несколько писем с общим вложением через mergeStorageUsage', async () => {
    const { contributor } = buildContributor({
      rows: [
        {
          fileId: 'f-shared',
          letterId: 'l-open',
          regNumber: 'ВХ-1',
          registeredAt: new Date('2026-12-06T10:00:00.000Z'),
          subject: 'Обычное письмо',
          confidential: false,
          projectId: null,
          deletedAt: null,
        },
        {
          fileId: 'f-shared',
          letterId: 'l-conf',
          regNumber: 'ВХ-2',
          registeredAt: new Date('2026-12-06T10:00:00.000Z'),
          subject: 'Закрытое письмо',
          confidential: true,
          projectId: null,
          deletedAt: null,
        },
      ],
    });

    const map = await contributor.inspectFileIds(['f-shared']);
    expect(map.get('f-shared')).toMatchObject({
      fileId: 'f-shared',
      source: 'letter',
      locked: true,
      confidential: true,
      privacyDomains: ['letter_confidential'],
    });
  });

  it('мягко удалённые письма: приватные сохраняют домены с deletedContextOnly, открытые пропускаются', async () => {
    const d = new Date('2026-12-10T10:00:00.000Z');
    const row = (fileId: string, letterId: string, extra: Record<string, unknown>) => ({
      fileId,
      letterId,
      regNumber: 'ВХ-9',
      registeredAt: d,
      subject: 'Тема',
      confidential: false,
      projectId: null,
      deletedAt: d,
      ...extra,
    });
    const { contributor } = buildContributor({
      projectStates: new Map([['proj-secret', { visibility: 'secret' }]]),
      rows: [
        row('f-del-conf', 'l-dc', { confidential: true }),
        row('f-del-sec', 'l-ds', { projectId: 'proj-secret' }),
        row('f-del-open', 'l-do', {}),
      ],
    });
    expect(await contributor.collectAll()).toEqual([
      {
        fileId: 'f-del-conf',
        source: 'letter',
        contextId: null,
        contextLabel: 'Письмо',
        locked: false,
        confidential: true,
        privacyDomains: ['letter_confidential'],
        deletedContextOnly: true,
      },
      {
        fileId: 'f-del-sec',
        source: 'letter',
        contextId: null,
        contextLabel: 'Письмо',
        locked: false,
        confidential: true,
        privacyDomains: ['secret_project'],
        deletedContextOnly: true,
      },
    ]);
    const inspected = await contributor.inspectFileIds(['f-del-conf', 'f-del-open']);
    expect(inspected.has('f-del-open')).toBe(false);
    expect(inspected.get('f-del-conf')?.deletedContextOnly).toBe(true);
  });
});
