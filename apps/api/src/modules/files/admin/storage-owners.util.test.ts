import { ErrorCode } from '@nodus/contracts';
import { describe, expect, it, vi } from 'vitest';

import { DomainException } from '../../../core/errors/domain-exception.js';
import type { StorageFileUsageRecord } from '../../../core/ports/storage-usage.port.js';
import {
  assertCanMutateStorageFiles,
  findConfidentialRootIds,
  findHiddenRootIds,
  findHiddenRootIdsByDerivedMap,
  inspectRootIdsWithDerived,
  inspectRootIdsWithDerivedMap,
} from './storage-owners.util.js';

/** Создаёт запись использования файла для unit-тестов утилит владельцев хранилища. */
function makeUsage(
  fileId: string,
  overrides: Partial<StorageFileUsageRecord> = {},
): StorageFileUsageRecord {
  return {
    fileId,
    source: 'group_chat',
    contextId: 'ctx-1',
    contextLabel: 'Беседа',
    locked: false,
    confidential: false,
    ...overrides,
  };
}

describe('storage-owners.util (#1709)', () => {
  it('inspectRootIdsWithDerivedMap схлопывает флаги деривата на корневой rootId и обрабатывает пустой список', async () => {
    const inspectFileIds = vi.fn(async () => new Map<string, StorageFileUsageRecord>());
    const usageRegistry = { inspectFileIds };

    const empty = await inspectRootIdsWithDerivedMap(usageRegistry as never, [], new Map());
    expect(empty.size).toBe(0);
    expect(inspectFileIds).not.toHaveBeenCalled();

    const tx = { marker: 'tx' };
    const derivedToRoot = new Map([['thumb-1', 'root-1']]);
    inspectFileIds.mockResolvedValueOnce(
      new Map([
        ['root-1', makeUsage('root-1', { source: 'group_chat', locked: false })],
        [
          'thumb-1',
          makeUsage('thumb-1', {
            source: 'letter',
            locked: true,
            confidential: true,
            privacyDomains: ['letter_confidential'],
          }),
        ],
      ]),
    );

    const result = await inspectRootIdsWithDerivedMap(
      usageRegistry as never,
      ['root-1', 'root-1'],
      derivedToRoot,
      tx as never,
    );

    expect(inspectFileIds).toHaveBeenCalledWith(['root-1', 'thumb-1'], tx);
    expect(result.get('root-1')).toMatchObject({
      fileId: 'root-1',
      source: 'letter',
      locked: true,
      confidential: true,
      privacyDomains: ['letter_confidential'],
    });
  });

  it('inspectRootIdsWithDerived загружает дериваты из db и игнорирует строки без derivedFrom', async () => {
    const findMany = vi.fn(async () => [
      { id: 'thumb-a', derivedFrom: 'root-a' },
      { id: 'ignored', derivedFrom: null },
    ]);
    const db = { fileObject: { findMany } };
    const inspectFileIds = vi.fn(
      async () =>
        new Map([
          [
            'thumb-a',
            makeUsage('thumb-a', {
              source: 'project',
              confidential: true,
              privacyDomains: ['secret_project'],
            }),
          ],
        ]),
    );
    const usageRegistry = { inspectFileIds };

    expect((await inspectRootIdsWithDerived(db as never, usageRegistry as never, [])).size).toBe(0);
    expect(findMany).not.toHaveBeenCalled();

    const res = await inspectRootIdsWithDerived(db as never, usageRegistry as never, [
      'root-a',
      'root-a',
    ]);
    expect(findMany).toHaveBeenCalledWith({
      where: { derivedFrom: { in: ['root-a'] } },
      select: { id: true, derivedFrom: true },
    });
    expect(inspectFileIds).toHaveBeenCalledWith(['root-a', 'thumb-a'], undefined);
    expect(res.get('root-a')?.privacyDomains).toEqual(['secret_project']);
  });

  it('findHiddenRootIdsByDerivedMap и findHiddenRootIds учитывают scope, boolean-флаг и домены дериватов', async () => {
    const derivedToRoot = new Map([['thumb-sec', 'root-sec']]);
    const usageRegistry = {
      inspectFileIds: vi.fn(
        async () =>
          new Map([
            ['root-open', makeUsage('root-open')],
            [
              'root-letter',
              makeUsage('root-letter', {
                confidential: true,
                privacyDomains: ['letter_confidential'],
              }),
            ],
            [
              'thumb-sec',
              makeUsage('thumb-sec', {
                confidential: true,
                privacyDomains: ['secret_project'],
              }),
            ],
          ]),
      ),
    };

    expect(
      (await findHiddenRootIdsByDerivedMap(usageRegistry as never, [], derivedToRoot, false)).size,
    ).toBe(0);

    // Профиль только с правом на письма видит root-letter, но не root-sec.
    const hiddenForLetterScope = await findHiddenRootIdsByDerivedMap(
      usageRegistry as never,
      ['root-open', 'root-letter', 'root-sec'],
      derivedToRoot,
      { allowedDomains: ['letter_confidential'] },
    );
    expect(hiddenForLetterScope).toEqual(new Set(['root-sec']));

    // При boolean=true открываются и письма, и секретные проекты.
    const hiddenWhenAllAllowed = await findHiddenRootIdsByDerivedMap(
      usageRegistry as never,
      ['root-open', 'root-letter', 'root-sec'],
      derivedToRoot,
      true,
    );
    expect(hiddenWhenAllAllowed.size).toBe(0);

    // findHiddenRootIds через db.fileObject при boolean=false скрывает оба домена.
    const db = {
      fileObject: {
        findMany: vi.fn(async () => [{ id: 'thumb-sec', derivedFrom: 'root-sec' }]),
      },
    };
    expect((await findHiddenRootIds(db as never, usageRegistry as never, [], false)).size).toBe(0);

    const hiddenAll = await findHiddenRootIds(
      db as never,
      usageRegistry as never,
      ['root-open', 'root-letter', 'root-sec'],
      false,
    );
    expect(hiddenAll).toEqual(new Set(['root-letter', 'root-sec']));
  });

  it('findConfidentialRootIds выделяет файлы с confidential=true или privacyDomains', async () => {
    const usageRegistry = {
      inspectFileIds: vi.fn(
        async () =>
          new Map([
            ['f-open', makeUsage('f-open')],
            ['f-conf', makeUsage('f-conf', { confidential: true })],
            ['f-dom', makeUsage('f-dom', { privacyDomains: ['private_task'] })],
          ]),
      ),
    };

    expect((await findConfidentialRootIds(usageRegistry as never, [])).size).toBe(0);
    const res = await findConfidentialRootIds(usageRegistry as never, [
      'f-open',
      'f-conf',
      'f-dom',
    ]);
    expect(res).toEqual(new Set(['f-conf', 'f-dom']));
  });

  it('assertCanMutateStorageFiles пропускает открытые файлы, бросает 403 для скрытых и 409 для locked', async () => {
    const db = {
      fileObject: {
        findMany: vi.fn(async () => [{ id: 'thumb-1', derivedFrom: 'root-1' }]),
      },
    };
    const inspectFileIds = vi.fn();
    const usageRegistry = { inspectFileIds };

    // Открытый незаблокированный файл проходит проверку.
    inspectFileIds.mockResolvedValueOnce(new Map([['root-1', makeUsage('root-1')]]));
    await expect(
      assertCanMutateStorageFiles(db as never, usageRegistry as never, ['root-1'], false),
    ).resolves.toBeUndefined();

    // Скрытый через дериват файл отклоняется с FORBIDDEN.
    inspectFileIds.mockResolvedValueOnce(
      new Map([
        ['thumb-1', makeUsage('thumb-1', { confidential: true, privacyDomains: ['private_task'] })],
      ]),
    );
    await expect(
      assertCanMutateStorageFiles(db as never, usageRegistry as never, ['root-1'], true),
    ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });

    // Видимый файл с locked=true (включая от деривата) отклоняется с 409 STORAGE_FILE_PROTECTED.
    inspectFileIds.mockResolvedValueOnce(
      new Map([
        [
          'thumb-1',
          makeUsage('thumb-1', {
            source: 'letter',
            locked: true,
            confidential: true,
            privacyDomains: ['letter_confidential'],
          }),
        ],
      ]),
    );
    await expect(
      assertCanMutateStorageFiles(db as never, usageRegistry as never, ['root-1'], {
        allowedDomains: ['letter_confidential'],
      }),
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof DomainException &&
        err.code === ErrorCode.STORAGE_FILE_PROTECTED &&
        err.httpStatus === 409 &&
        Array.isArray((err.details as { protectedIds?: unknown })?.protectedIds) &&
        ((err.details as { protectedIds: string[] }).protectedIds[0] ?? '') === 'root-1',
    );
  });
});
