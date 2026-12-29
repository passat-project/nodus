import { describe, expect, it, vi } from 'vitest';
import { ErrorCode } from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { assertForwardConversationsAllowed } from './conversation-popup-mask.helper.js';

/** Мок транзакции для проверки сквозной передачи `tx` без открытия второго соединения пула. */
const TX = { tag: 'tx-forward' } as unknown as TransactionClient;

/** Описание тестовой беседы для сборки моков репозиториев и портов. */
interface ConvSpec {
  type:
    'direct' | 'group' | 'task' | 'letter' | 'project_chat' | 'project_channel' | 'project_node';
  projectId: string | null;
  taskId?: string | null;
  letterId?: string | null;
}

/** Собирает зависимости для `assertForwardConversationsAllowed` из карты бесед и сущностей. */
function makeDeps(cfg: {
  convs: Record<string, ConvSpec>;
  projects?: Record<string, 'open' | 'secret'>;
  tasks?: Record<
    string,
    { projectId: string | null; confidential?: boolean; deleted?: boolean; closed?: boolean }
  >;
  letters?: Record<
    string,
    { projectId: string | null; confidential?: boolean; deleted?: boolean; closed?: boolean }
  >;
  useLetterPrivacyStates?: boolean;
  omitProjectReader?: boolean;
  omitTaskProjectIdAndClosed?: boolean;
}) {
  const projects = cfg.projects ?? {};
  const tasks = cfg.tasks ?? {};
  const letters = cfg.letters ?? {};

  const conversations = {
    findTypeAndPermissions: vi.fn(async (id: string) => {
      const c = cfg.convs[id];
      return c
        ? {
            id,
            type: c.type,
            systemKey: null,
            permissions: {},
            projectId: c.projectId,
            taskId: c.taskId ?? null,
            letterId: c.letterId ?? null,
          }
        : null;
    }),
    findTaskId: vi.fn(async (id: string) => cfg.convs[id]?.taskId ?? null),
    findLetterId: vi.fn(async (id: string) => cfg.convs[id]?.letterId ?? null),
  };

  const projectReader = cfg.omitProjectReader
    ? undefined
    : {
        knowledgeStates: vi.fn(async (ids: readonly string[]) => {
          const entries = ids
            .filter((id) => Boolean(projects[id]))
            .map((id) => [id, { status: 'active', visibility: projects[id]!, name: id }] as const);
          return new Map(entries);
        }),
      };

  const taskChat = {
    confidentialTaskIds: vi.fn(async (ids: readonly string[]) => {
      const denied = new Set<string>();
      for (const id of ids) {
        const t = tasks[id];
        if (!t || t.deleted || t.confidential || (t.projectId && projects[t.projectId] !== 'open'))
          denied.add(id);
      }
      return denied;
    }),
    ...(cfg.omitTaskProjectIdAndClosed
      ? {}
      : {
          projectIdAndClosed: vi.fn(async (id: string) => {
            const t = tasks[id];
            return t
              ? {
                  projectId: t.projectId,
                  closed: Boolean(t.closed || t.deleted),
                  deleted: Boolean(t.deleted),
                }
              : null;
          }),
        }),
  };

  const letterPrivacyStates = vi.fn(async (ids: readonly string[]) => {
    const entries = ids
      .filter((id) => Boolean(letters[id]))
      .map((id) => {
        const l = letters[id]!;
        return [
          id,
          {
            confidential: Boolean(l.confidential),
            registeredAt: new Date(),
            deletedAt: l.deleted ? new Date() : null,
            projectId: l.projectId,
          },
        ] as const;
      });
    return new Map(entries);
  });

  const letterChat = {
    textDeniedLetterIds: vi.fn(async (ids: readonly string[]) => {
      const denied = new Set<string>();
      for (const id of ids) {
        const l = letters[id];
        if (!l || l.deleted || l.confidential || (l.projectId && projects[l.projectId] !== 'open'))
          denied.add(id);
      }
      return denied;
    }),
    ...(cfg.useLetterPrivacyStates === false
      ? {
          projectIdAndClosed: vi.fn(async (id: string) => {
            const l = letters[id];
            return l
              ? {
                  projectId: l.projectId,
                  closed: Boolean(l.closed || l.deleted),
                  deleted: Boolean(l.deleted),
                }
              : null;
          }),
        }
      : { letterPrivacyStates }),
  };

  return { conversations, projectReader, taskChat, letterChat, letterPrivacyStates };
}

/** Вызывает проверяемую функцию с фиксированной транзакцией `TX`. */
const check = (
  deps: ReturnType<typeof makeDeps>,
  sourceConversationId: string,
  targetConversationId: string,
) =>
  assertForwardConversationsAllowed({
    ...deps,
    sourceConversationId,
    targetConversationId,
    tx: TX,
  });

describe('assertForwardConversationsAllowed — пересылка в секретные проекты и внутри одного проекта (#2006)', () => {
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

    await expect(check(deps, 'taskSecret', 'taskSecret')).resolves.toBeUndefined();
    expect(deps.conversations.findTypeAndPermissions).not.toHaveBeenCalled();

    await expect(check(deps, 'direct', 'taskSecret')).resolves.toBeUndefined();
    await expect(check(deps, 'direct', 'letterSecret')).resolves.toBeUndefined();
  });

  it('разрешает пересылку внутри одного секретного проекта (задачи, чат, канал, папка, секретное письмо)', async () => {
    const deps = makeDeps({
      projects: { pSecret: 'secret' },
      tasks: { t1: { projectId: 'pSecret' }, t2: { projectId: 'pSecret' } },
      letters: { lConf: { projectId: 'pSecret', confidential: true } },
      convs: {
        task1: { type: 'task', projectId: 'pSecret', taskId: 't1' },
        task2: { type: 'task', projectId: 'pSecret', taskId: 't2' },
        projChat: { type: 'project_chat', projectId: 'pSecret' },
        projChannel: { type: 'project_channel', projectId: 'pSecret' },
        projNode: { type: 'project_node', projectId: 'pSecret' },
        letterConf: { type: 'letter', projectId: 'pSecret', letterId: 'lConf' },
      },
    });

    await expect(check(deps, 'task1', 'task2')).resolves.toBeUndefined();
    expect(deps.taskChat.projectIdAndClosed).toHaveBeenCalledWith('t1', TX);
    expect(deps.taskChat.projectIdAndClosed).toHaveBeenCalledWith('t2', TX);

    // Секретное письмо, подключённое к секретному проекту → задача того же проекта.
    await expect(check(deps, 'letterConf', 'task2')).resolves.toBeUndefined();
    expect(deps.letterPrivacyStates).toHaveBeenCalledWith(['lConf'], TX);

    for (const source of ['projChat', 'projChannel', 'projNode']) {
      await expect(check(deps, source, 'task1')).resolves.toBeUndefined();
    }

    // Fallback на `letterChat.projectIdAndClosed`, когда `letterPrivacyStates` не задан.
    const fallbackDeps = makeDeps({
      useLetterPrivacyStates: false,
      projects: { pSecret: 'secret' },
      tasks: { t1: { projectId: 'pSecret' } },
      letters: { lConf: { projectId: 'pSecret', confidential: true } },
      convs: {
        letterConf: { type: 'letter', projectId: 'pSecret', letterId: 'lConf' },
        task1: { type: 'task', projectId: 'pSecret', taskId: 't1' },
      },
    });
    await expect(check(fallbackDeps, 'letterConf', 'task1')).resolves.toBeUndefined();
  });

  it('запрещает вынос из секретного проекта наружу и из конфиденциального письма в открытом проекте', async () => {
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
        direct: { type: 'direct', projectId: null },
        group: { type: 'group', projectId: null },
      },
    });

    for (const target of ['direct', 'group', 'taskOpen', 'taskB', 'taskNoProj']) {
      await expect(check(deps, 'taskA', target)).rejects.toMatchObject({
        code: ErrorCode.CHAT_CONFIDENTIAL_FORWARD_FORBIDDEN,
      });
    }
    await expect(check(deps, 'letterConfOpen', 'taskOpen')).rejects.toMatchObject({
      code: ErrorCode.CHAT_CONFIDENTIAL_FORWARD_FORBIDDEN,
    });
  });

  it('блокирует удалённые сущности, рассинхрон conversations.project_id и работает fail-closed без портов', async () => {
    const deps = makeDeps({
      projects: { pSecret: 'secret', pOther: 'secret' },
      tasks: {
        tDeleted: { projectId: 'pSecret', deleted: true },
        tLive: { projectId: 'pSecret' },
        tMoved: { projectId: 'pOther' },
      },
      letters: { lDeleted: { projectId: 'pSecret', confidential: true, deleted: true } },
      convs: {
        taskDeleted: { type: 'task', projectId: 'pSecret', taskId: 'tDeleted' },
        taskLive: { type: 'task', projectId: 'pSecret', taskId: 'tLive' },
        taskMovedStale: { type: 'task', projectId: 'pSecret', taskId: 'tMoved' },
        letterDeleted: { type: 'letter', projectId: 'pSecret', letterId: 'lDeleted' },
      },
    });

    for (const [src, dst] of [
      ['taskDeleted', 'taskLive'],
      ['taskLive', 'taskDeleted'],
      ['letterDeleted', 'taskLive'],
      ['taskLive', 'taskMovedStale'],
    ] as const) {
      await expect(check(deps, src, dst)).rejects.toMatchObject({
        code: ErrorCode.CHAT_CONFIDENTIAL_FORWARD_FORBIDDEN,
      });
    }

    const base = {
      tasks: { t1: { projectId: 'pSecret' }, t2: { projectId: 'pSecret' } },
      convs: {
        task1: { type: 'task' as const, projectId: 'pSecret', taskId: 't1' },
        task2: { type: 'task' as const, projectId: 'pSecret', taskId: 't2' },
      },
    };
    for (const bad of [
      makeDeps({ ...base, projects: { pSecret: 'secret' }, omitProjectReader: true }),
      makeDeps({ ...base, projects: { pSecret: 'secret' }, omitTaskProjectIdAndClosed: true }),
      makeDeps({ ...base, projects: {} }),
    ]) {
      await expect(check(bad, 'task1', 'task2')).rejects.toMatchObject({
        code: ErrorCode.CHAT_CONFIDENTIAL_FORWARD_FORBIDDEN,
      });
    }
  });
});
