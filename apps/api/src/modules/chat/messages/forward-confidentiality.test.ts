import { describe, expect, it, vi } from 'vitest';
import { ErrorCode } from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { AiPrivacyContext } from '../../../core/privacy/ai-privacy-context.js';
import {
  assertForwardConversationsAllowed,
  ForwardPrivacyRetryError,
} from './message-forward-privacy.helper.js';

/** Мок транзакции для проверки сквозной передачи `tx` без открытия второго соединения пула. */
const TX = { tag: 'tx-forward' } as unknown as TransactionClient;

/** Описание тестовой беседы для сборки моков репозиториев и портов. */
interface ConvSpec {
  type:
    'direct' | 'group' | 'task' | 'letter' | 'project_chat' | 'project_channel' | 'project_node';
  projectId: string | null;
  taskId?: string | null;
  letterId?: string | null;
  nodeId?: string | null;
  entityClosed?: boolean;
}

/** Собирает зависимости для `assertForwardConversationsAllowed` из карты бесед и сущностей. */
function makeDeps(cfg: {
  convs: Record<string, ConvSpec>;
  projects?: Record<string, 'open' | 'secret'>;
  tasks?: Record<string, { projectId: string | null; confidential?: boolean; deleted?: boolean }>;
  letters?: Record<string, { projectId: string | null; confidential?: boolean; deleted?: boolean }>;
  omitProjectReader?: boolean;
  omitTaskForwardStates?: boolean;
}) {
  const projects = cfg.projects ?? {};
  const tasks = cfg.tasks ?? {};
  const letters = cfg.letters ?? {};
  const lockOrder: string[] = [];

  const conversations = {
    findTypeAndPermissions: vi.fn(async (id: string) => {
      const c = cfg.convs[id];
      return c
        ? {
            id,
            type: c.type,
            title: null,
            systemKey: null,
            permissions: {},
            projectId: c.projectId,
            taskId: c.taskId ?? null,
            letterId: c.letterId ?? null,
            nodeId: c.nodeId ?? null,
            entityClosed: Boolean(c.entityClosed),
          }
        : null;
    }),
    findTaskId: vi.fn(async (id: string) => cfg.convs[id]?.taskId ?? null),
    findLetterId: vi.fn(async (id: string) => cfg.convs[id]?.letterId ?? null),
  };

  const projectReader = cfg.omitProjectReader
    ? undefined
    : {
        knowledgeStates: vi.fn(
          async (
            ids: readonly string[],
            _tx?: TransactionClient,
            opts?: { lockForShare?: boolean },
          ) => {
            if (opts?.lockForShare) lockOrder.push(`projects:${ids.join(',')}`);
            const entries = ids
              .filter((id) => Boolean(projects[id]))
              .map(
                (id) => [id, { status: 'active', visibility: projects[id]!, name: id }] as const,
              );
            return new Map(entries);
          },
        ),
      };

  const makeDenied = (
    map: Record<string, { projectId: string | null; confidential?: boolean; deleted?: boolean }>,
  ) =>
    vi.fn(
      async (ids: readonly string[]) =>
        new Set(
          ids.filter((id) => {
            const x = map[id];
            return (
              !x ||
              x.deleted ||
              x.confidential ||
              Boolean(x.projectId && projects[x.projectId] !== 'open')
            );
          }),
        ),
    );
  const makeStates = (
    kind: 'tasks' | 'letters',
    map: Record<string, { projectId: string | null; confidential?: boolean; deleted?: boolean }>,
  ) =>
    vi.fn(async (ids: readonly string[]) => {
      lockOrder.push(`${kind}:${ids.join(',')}`);
      return new Map(
        ids
          .filter((id) => Boolean(map[id]))
          .map((id) => [
            id,
            {
              projectId: map[id]!.projectId,
              confidential: Boolean(map[id]!.confidential),
              deleted: Boolean(map[id]!.deleted),
            },
          ]),
      );
    });
  const taskChat = cfg.omitTaskForwardStates
    ? { confidentialTaskIds: vi.fn(async (ids: readonly string[]) => new Set(ids)) }
    : { confidentialTaskIds: makeDenied(tasks), forwardPrivacyStates: makeStates('tasks', tasks) };
  const letterChat = {
    textDeniedLetterIds: makeDenied(letters),
    forwardPrivacyStates: makeStates('letters', letters),
  };

  return { conversations, projectReader, taskChat, letterChat, lockOrder };
}

/** Вызывает проверяемую функцию с фиксированной транзакцией `TX`. */
const check = (
  deps: ReturnType<typeof makeDeps>,
  sourceConversationId: string,
  targetConversationId: string,
  opts?: { extraProjectIds?: readonly string[]; allowRetry?: boolean },
) =>
  assertForwardConversationsAllowed({
    ...deps,
    sourceConversationId,
    targetConversationId,
    tx: TX,
    ...opts,
  });

describe('assertForwardConversationsAllowed — политика пересылки, FOR SHARE и живость папок (#2006)', () => {
  it('разрешает пересылку в ту же беседу и из открытых/личных бесед в секретные и конфиденциальные', async () => {
    const deps = makeDeps({
      projects: { pSecret: 'secret' },
      tasks: { tSecret: { projectId: 'pSecret' } },
      letters: { lSecret: { projectId: 'pSecret', confidential: true } },
      convs: {
        direct: { type: 'direct', projectId: null },
        taskSecret: { type: 'task', projectId: 'pSecret', taskId: 'tSecret' },
        letterSecret: { type: 'letter', projectId: 'pSecret', letterId: 'lSecret' },
      },
    });

    const same = await check(deps, 'taskSecret', 'taskSecret');
    expect(same.sourceConfidential).toBe(true);
    expect(same.targetConversation?.id).toBe('taskSecret');

    const toTask = await check(deps, 'direct', 'taskSecret');
    expect(toTask).toMatchObject({ sourceConfidential: false, targetConfidential: true });

    const toLetter = await check(deps, 'direct', 'letterSecret');
    expect(toLetter).toMatchObject({ sourceConfidential: false, targetConfidential: true });
  });

  it('разрешает пересылку внутри одного секретного проекта в каноническом порядке блокировок projects → tasks → letters', async () => {
    const deps = makeDeps({
      projects: { pSecret: 'secret' },
      tasks: { t1: { projectId: 'pSecret' }, t2: { projectId: 'pSecret' } },
      letters: { lConf: { projectId: 'pSecret', confidential: true } },
      convs: {
        task1: { type: 'task', projectId: 'pSecret', taskId: 't1' },
        task2: { type: 'task', projectId: 'pSecret', taskId: 't2' },
        projChat: { type: 'project_chat', projectId: 'pSecret' },
        projChannel: { type: 'project_channel', projectId: 'pSecret' },
        projNode: { type: 'project_node', projectId: 'pSecret', nodeId: 'node-1' },
        closedSecretNode: {
          type: 'project_node',
          projectId: 'pSecret',
          nodeId: 'node-2',
          entityClosed: true,
        },
        letterConf: { type: 'letter', projectId: 'pSecret', letterId: 'lConf' },
      },
    });

    await expect(check(deps, 'letterConf', 'task2')).resolves.toMatchObject({
      sourceConfidential: true,
      targetConfidential: true,
    });
    expect(deps.lockOrder).toEqual(['projects:pSecret', 'tasks:t2', 'letters:lConf']);

    await expect(check(deps, 'task2', 'task1')).resolves.toBeDefined();
    for (const source of ['projChat', 'projChannel', 'projNode', 'closedSecretNode']) {
      await expect(check(deps, source, 'task1')).resolves.toBeDefined();
    }
  });

  it('не считает живую папку завершённого/архивного открытого проекта конфиденциальной и режет облачный ИИ под FOR SHARE', async () => {
    const deps = makeDeps({
      projects: { pOpen: 'open', pSecret: 'secret' },
      convs: {
        closedOpenNode: {
          type: 'project_node',
          projectId: 'pOpen',
          nodeId: 'node-open-1',
          entityClosed: true,
        },
        direct: { type: 'direct', projectId: null },
        secretChat: { type: 'project_chat', projectId: 'pSecret' },
      },
    });

    // Живая папка завершённого открытого проекта — открытая беседа (можно пересылать наружу, без изоляции).
    await expect(check(deps, 'closedOpenNode', 'direct')).resolves.toMatchObject({
      sourceConfidential: false,
      targetConfidential: false,
    });
    await expect(check(deps, 'direct', 'closedOpenNode')).resolves.toMatchObject({
      sourceConfidential: false,
      targetConfidential: false,
    });

    // В облачном ИИ-контуре проверка строго под FOR SHARE отдаёт 404 без оракула 403.
    await expect(
      AiPrivacyContext.run(true, () => check(deps, 'direct', 'secretChat')),
    ).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });
    await expect(
      AiPrivacyContext.run(true, () => check(deps, 'secretChat', 'direct')),
    ).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });
  });

  it('запрещает вынос из секретного проекта наружу, из конфиденциального письма в открытый проект и из удалённой папки', async () => {
    const deps = makeDeps({
      projects: { pSecretA: 'secret', pSecretB: 'secret', pOpen: 'open' },
      tasks: {
        tA: { projectId: 'pSecretA' },
        tB: { projectId: 'pSecretB' },
        tOpen: { projectId: 'pOpen' },
        tNoProj: { projectId: null },
      },
      letters: { lConfOpen: { projectId: 'pOpen', confidential: true } },
      convs: {
        taskA: { type: 'task', projectId: 'pSecretA', taskId: 'tA' },
        taskB: { type: 'task', projectId: 'pSecretB', taskId: 'tB' },
        taskOpen: { type: 'task', projectId: 'pOpen', taskId: 'tOpen' },
        taskNoProj: { type: 'task', projectId: null, taskId: 'tNoProj' },
        letterConfOpen: { type: 'letter', projectId: 'pOpen', letterId: 'lConfOpen' },
        deletedNode: {
          type: 'project_node',
          projectId: 'pSecretA',
          nodeId: null,
          entityClosed: true,
        },
        direct: { type: 'direct', projectId: null },
      },
    });

    for (const [src, dst] of [
      ['taskA', 'direct'],
      ['taskA', 'taskOpen'],
      ['taskA', 'taskB'],
      ['taskA', 'taskNoProj'],
      ['letterConfOpen', 'taskOpen'],
      ['deletedNode', 'taskA'],
      ['taskA', 'deletedNode'],
    ] as const) {
      await expect(check(deps, src, dst)).rejects.toMatchObject({
        code: ErrorCode.CHAT_CONFIDENTIAL_FORWARD_FORBIDDEN,
      });
    }
  });

  it('сигнализирует ForwardPrivacyRetryError и блокирует удалённые/без портов', async () => {
    const deps = makeDeps({
      projects: { pSecret: 'secret', pOther: 'secret' },
      tasks: {
        tLive: { projectId: 'pSecret' },
        tDeleted: { projectId: 'pSecret', deleted: true },
        tMoved: { projectId: 'pOther' },
      },
      convs: {
        taskLive: { type: 'task', projectId: 'pSecret', taskId: 'tLive' },
        taskDeleted: { type: 'task', projectId: 'pSecret', taskId: 'tDeleted' },
        taskMovedStale: { type: 'task', projectId: 'pSecret', taskId: 'tMoved' },
      },
    });
    await expect(
      check(deps, 'taskLive', 'taskMovedStale', { allowRetry: true }),
    ).rejects.toBeInstanceOf(ForwardPrivacyRetryError);
    for (const [src, dst, opts] of [
      ['taskLive', 'taskMovedStale', { extraProjectIds: ['pOther'], allowRetry: false }],
      ['taskDeleted', 'taskLive', undefined],
      ['taskLive', 'taskDeleted', undefined],
    ] as const) {
      await expect(check(deps, src, dst, opts)).rejects.toMatchObject({
        code: ErrorCode.CHAT_CONFIDENTIAL_FORWARD_FORBIDDEN,
      });
    }
    const noProj = makeDeps({
      omitProjectReader: true,
      projects: { pSecret: 'secret' },
      tasks: { t1: { projectId: 'pSecret' }, t2: { projectId: 'pSecret' } },
      convs: {
        t1: { type: 'task', projectId: 'pSecret', taskId: 't1' },
        t2: { type: 'task', projectId: 'pSecret', taskId: 't2' },
      },
    });
    await expect(check(noProj, 't1', 't2')).rejects.toMatchObject({
      code: ErrorCode.CHAT_CONFIDENTIAL_FORWARD_FORBIDDEN,
    });
  });
});
