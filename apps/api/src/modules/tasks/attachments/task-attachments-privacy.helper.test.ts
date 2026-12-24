import { ErrorCode, Permission, type AuthUser } from '@nodus/contracts';
import { describe, expect, it, vi } from 'vitest';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type { ProjectReader } from '../../projects/ports/project-reader.port.js';
import {
  assertAttachmentUploadLimit,
  assertResultAttachmentDeletable,
  assertTaskVisibleInTx,
  isProjectSecretFailClosed,
  loadSecretProjectIdsFailClosed,
} from './task-attachments-privacy.helper.js';

const P_OPEN = '11111111-1111-4111-8111-111111111111';
const P_SECRET = '22222222-2222-4222-8222-222222222222';
const P_MISSING = '33333333-3333-4333-8333-333333333333';
const TX = { tag: 'tx' } as unknown as TransactionClient;

const makeUser = (id: string, permissions: string[] = []): AuthUser => ({
  id,
  email: `${id}@local`,
  displayName: 'User',
  permissions,
  avatarUrl: null,
  departmentId: null,
  companyTimezone: 'Europe/Minsk',
});

describe('task-attachments-privacy.helper (#495)', () => {
  it('loadSecretProjectIdsFailClosed и isProjectSecretFailClosed работают fail-closed без порта или при отсутствии state', async () => {
    expect(await loadSecretProjectIdsFailClosed(undefined, [null, ''])).toEqual(new Set());
    expect(await loadSecretProjectIdsFailClosed(undefined, [P_OPEN])).toEqual(new Set([P_OPEN]));
    expect(await isProjectSecretFailClosed(undefined, null)).toBe(false);
    expect(await isProjectSecretFailClosed(undefined, P_OPEN)).toBe(true);

    const projects = {
      knowledgeStates: vi.fn(
        async () =>
          new Map([
            [P_OPEN, { status: 'active', visibility: 'open' as const, name: 'Open' }],
            [P_SECRET, { status: 'active', visibility: 'secret' as const, name: 'Secret' }],
          ]),
      ),
    } as unknown as ProjectReader;

    const res = await loadSecretProjectIdsFailClosed(projects, [P_OPEN, P_SECRET, P_MISSING], TX);
    expect(projects.knowledgeStates).toHaveBeenCalledWith([P_OPEN, P_SECRET, P_MISSING], TX);
    expect(res).toEqual(new Set([P_SECRET, P_MISSING]));
    expect(await isProjectSecretFailClosed(projects, P_OPEN, TX)).toBe(false);
    expect(await isProjectSecretFailClosed(projects, P_SECRET, TX)).toBe(true);
  });

  it('assertTaskVisibleInTx проверяет confidential и членство в секретном проекте внутри tx', async () => {
    const projects = {
      knowledgeStates: vi.fn(
        async () => new Map([[P_SECRET, { status: 'active', visibility: 'secret', name: 'S' }]]),
      ),
      rolesIn: vi.fn(async (uid: string) => ({
        [P_SECRET]: uid === 'member' ? ['participant'] : [],
      })),
    } as unknown as ProjectReader;

    const confTask = {
      confidential: true,
      projectId: null,
      systemState: 'active',
      creatorId: 'creator',
      assigneeId: 'assignee',
      participants: [],
    };
    await expect(
      assertTaskVisibleInTx(
        projects,
        makeUser('outsider', [Permission.TASK_MANAGE_ANY]),
        confTask,
        TX,
      ),
    ).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });
    await expect(
      assertTaskVisibleInTx(projects, makeUser('creator'), confTask, TX),
    ).resolves.toBeUndefined();

    const secretTask = {
      confidential: false,
      projectId: P_SECRET,
      systemState: 'active',
      creatorId: 'creator',
      assigneeId: 'assignee',
      participants: [],
    };
    await expect(
      assertTaskVisibleInTx(projects, makeUser('outsider'), secretTask, TX),
    ).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });
    await expect(
      assertTaskVisibleInTx(projects, makeUser('member'), secretTask, TX),
    ).resolves.toBeUndefined();
    await expect(
      assertTaskVisibleInTx(projects, makeUser('assignee'), secretTask, TX),
    ).resolves.toBeUndefined();
    await expect(
      assertTaskVisibleInTx(
        projects,
        makeUser('assignee'),
        { ...secretTask, systemState: 'closed' },
        TX,
      ),
    ).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });
    await expect(
      assertTaskVisibleInTx(
        projects,
        makeUser('sec-admin', [Permission.PROJECT_VIEW_SECRET]),
        secretTask,
        TX,
      ),
    ).resolves.toBeUndefined();
    await expect(
      assertTaskVisibleInTx(undefined, makeUser('member'), secretTask, TX),
    ).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });
  });

  it('assertAttachmentUploadLimit ограничивает число непривязанных черновиков scope=result, а assertResultAttachmentDeletable защищает используемые файлы (#1848)', async () => {
    const twentyDrafts = Array.from({ length: 20 }, (_, i) => `f-${i}`);
    const attachments = {
      countByTask: vi.fn(async () => 0),
      findLiveResultFileIdsByTask: vi.fn(async () => twentyDrafts),
    };
    const resultsRepo = {
      findReferencedFileIds: vi.fn(async () => new Set<string>()),
    };

    await expect(
      assertAttachmentUploadLimit(
        't1',
        true,
        { attachments: attachments as never, resultsRepo: resultsRepo as never },
        TX,
      ),
    ).rejects.toMatchObject({ code: ErrorCode.TASK_ATTACHMENT_LIMIT });

    // Если один файл привязан к живому итогу, черновиков 19 (< 20) — загрузка разрешена, но прямое удаление запрещено.
    resultsRepo.findReferencedFileIds.mockResolvedValue(new Set(['f-0']));
    await expect(
      assertAttachmentUploadLimit(
        't1',
        true,
        { attachments: attachments as never, resultsRepo: resultsRepo as never },
        TX,
      ),
    ).resolves.toBeUndefined();

    await expect(
      assertResultAttachmentDeletable(
        't1',
        { fileId: 'f-0', scope: 'result' },
        resultsRepo as never,
        TX,
      ),
    ).rejects.toMatchObject({ code: ErrorCode.CONFLICT });

    await expect(
      assertResultAttachmentDeletable(
        't1',
        { fileId: 'f-1', scope: 'result' },
        resultsRepo as never,
        TX,
      ),
    ).resolves.toBeUndefined();
  });
});
