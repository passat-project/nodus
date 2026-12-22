import { describe, expect, it, vi } from 'vitest';
import { ErrorCode } from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { AiPrivacyContext } from '../../../core/privacy/ai-privacy-context.js';
import { ProjectNodeChatService } from './project-node-chat.service.js';

/** Модульные тесты `ProjectNodeChatService` (#1711): fail-closed приватность папок секретного проекта. */
describe('ProjectNodeChatService (#1711)', () => {
  const ACTOR = { id: 'u-1', permissions: [] as string[] };
  const NODE = { id: 'n-1', name: 'Раздел КР', kindCode: 'section', deleted: false };

  function makeDeps(opts: { visibility?: 'open' | 'secret' | null; managerActive?: boolean } = {}) {
    const tx = {} as TransactionClient;
    const repo = {
      findByNode: vi.fn(async () => null),
      findOrCreate: vi.fn(async () => ({ id: 'conv-node-1', created: true })),
      addMembers: vi.fn(async () => undefined),
      setFollowing: vi.fn(async () => undefined),
    };
    const memberships = {
      listActiveMemberIds: vi.fn(async () => ['u-1']),
      setFollowingMany: vi.fn(async () => undefined),
    };
    const conversations = {
      item: vi.fn(async () => ({ id: 'conv-node-1', node: NODE })),
    };
    const messages = {
      sendInTx: vi.fn(async () => ({
        message: { id: 'm-1', seq: 1 },
        members: [],
        replayed: false,
      })),
      runPostSendEffects: vi.fn(async (_a: unknown, _c: unknown, _b: unknown, res: unknown) => res),
    };
    const messageMapper = {
      toDto: vi.fn(async () => ({ id: 'm-1', seq: 1 })),
    };
    const txRunner = {
      run: vi.fn(async <T>(fn: (client: TransactionClient) => Promise<T>) => fn(tx)),
    };
    const eventBus = { emit: vi.fn(async () => undefined) };
    const projects = {
      canView: vi.fn(async () => true),
      roster: vi.fn(async () => ({
        managerId: 'u-1',
        managerActive: opts.managerActive ?? true,
        memberIds: opts.managerActive === false ? [] : ['u-2'],
      })),
      nodeInfo: vi.fn(async () => NODE),
      lockNodeStructureForChat: vi.fn(async () => true),
    };
    const userProfiles = {
      findRefs: vi.fn(async () => [{ id: 'u-1', displayName: 'Алиса', avatarUrl: null }]),
    };
    const projectReader =
      opts.visibility === null
        ? undefined
        : {
            knowledgeStates: vi.fn(
              async () =>
                new Map([
                  ['p-1', { status: 'active', visibility: opts.visibility ?? 'open', name: 'П' }],
                ]),
            ),
          };
    const service = new ProjectNodeChatService(
      repo as never,
      memberships as never,
      conversations as never,
      messages as never,
      messageMapper as never,
      txRunner as never,
      eventBus as never,
      projects as never,
      userProfiles as never,
      projectReader as never,
    );
    return { service, messages, messageMapper, projects, projectReader };
  }

  it('передаёт confidential=true и skipOcr=true для секретного проекта и fail-closed без projectReader', async () => {
    const secret = makeDeps({ visibility: 'secret' });
    await secret.service.sendFirstMessage(
      'p-1',
      'n-1',
      ACTOR,
      { text: 'Секретное обсуждение', attachmentIds: [] },
      'cid-1',
    );
    expect(secret.messages.sendInTx).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ confidential: true, skipOcr: true }),
    );
    expect(secret.messageMapper.toDto).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ skipPreviewWarmup: true }),
    );

    const noReader = makeDeps({ visibility: null });
    await noReader.service.sendFirstMessage(
      'p-1',
      'n-1',
      ACTOR,
      { text: 'Fail-closed', attachmentIds: [] },
      'cid-2',
    );
    expect(noReader.messages.sendInTx).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ confidential: true, skipOcr: true }),
    );
  });

  it('для открытого проекта передаёт confidential=false, skipOcr=false; при AiPrivacyContext скрывает секретный проект', async () => {
    const open = makeDeps({ visibility: 'open' });
    await open.service.sendFirstMessage(
      'p-1',
      'n-1',
      ACTOR,
      { text: 'Открытое обсуждение', attachmentIds: [] },
      'cid-3',
    );
    expect(open.messages.sendInTx).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ confidential: false, skipOcr: false }),
    );

    const secret = makeDeps({ visibility: 'secret' });
    await expect(
      AiPrivacyContext.run(true, () =>
        secret.service.sendFirstMessage(
          'p-1',
          'n-1',
          ACTOR,
          { text: 'Из ИИ', attachmentIds: [] },
          'cid-4',
        ),
      ),
    ).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });
  });

  it('отклоняет неактивного руководителя проекта (managerActive=false)', async () => {
    const { service } = makeDeps({ managerActive: false });
    await expect(service.getForUser('p-1', 'n-1', ACTOR)).rejects.toMatchObject({
      code: ErrorCode.NOT_FOUND,
    });
  });
});
