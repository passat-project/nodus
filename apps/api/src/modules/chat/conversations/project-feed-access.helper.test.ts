import { describe, expect, it, vi } from 'vitest';

import { checkProjectFeedAccess } from './project-feed-access.helper.js';

/** Модульные тесты `checkProjectFeedAccess` (#1711): закрытие приватных задач и незарегистрированных писем. */
describe('checkProjectFeedAccess (#1711)', () => {
  const ACTOR = { id: 'u-1', permissions: [] as string[] };

  function makeDeps(opts: {
    convType: 'task' | 'letter';
    taskPublic?: boolean;
    letterPublic?: boolean;
    letterRegistered?: boolean;
  }) {
    return {
      conversations: {
        findTypeAndPermissions: vi.fn(async () => ({
          type: opts.convType,
          projectId: 'p-1',
          taskId: opts.convType === 'task' ? 't-1' : null,
          letterId: opts.convType === 'letter' ? 'l-1' : null,
          permissions: null,
        })),
      },
      projects: {
        canView: vi.fn(async () => true),
        roster: vi.fn(async () => ({ managerId: 'u-mgr', memberIds: ['u-1'] })),
      },
      taskChat: {
        confidentialTaskIds: vi.fn(async () => new Set<string>()),
        canView: vi.fn(async () => true),
        projectIdAndClosed: vi.fn(async () => ({ projectId: 'p-1', closed: false })),
        isPublicToProject: vi.fn(async () => opts.taskPublic ?? true),
      },
      letterChat: {
        textDeniedLetterIds: vi.fn(async () => new Set<string>()),
        canView: vi.fn(async () => true),
        projectIdAndClosed: vi.fn(async () => ({ projectId: 'p-1', closed: false })),
        letterFeedMeta: vi.fn(async () => [
          {
            id: 'l-1',
            registered: opts.letterRegistered ?? true,
            confidential: false,
          },
        ]),
        isPublicToProject: vi.fn(async () => opts.letterPublic ?? true),
      },
    };
  }

  it('запрещает read-only доступ к приватной/restricted задаче даже для участника проекта', async () => {
    const deps = makeDeps({ convType: 'task', taskPublic: false });
    expect(await checkProjectFeedAccess(deps as never, 'c-task', ACTOR)).toEqual({
      allowed: false,
      canJoin: false,
    });
  });

  it('запрещает read-only доступ к незарегистрированному или непубличному письму', async () => {
    const unreg = makeDeps({ convType: 'letter', letterRegistered: false, letterPublic: true });
    expect(await checkProjectFeedAccess(unreg as never, 'c-letter', ACTOR)).toEqual({
      allowed: false,
      canJoin: false,
    });

    const nonPublic = makeDeps({ convType: 'letter', letterRegistered: true, letterPublic: false });
    expect(await checkProjectFeedAccess(nonPublic as never, 'c-letter', ACTOR)).toEqual({
      allowed: false,
      canJoin: false,
    });
  });

  it('разрешает read-only доступ к публичной задаче и зарегистрированному публичному письму', async () => {
    const okTask = makeDeps({ convType: 'task', taskPublic: true });
    expect(await checkProjectFeedAccess(okTask as never, 'c-task', ACTOR)).toMatchObject({
      allowed: true,
      canJoin: true,
      entityType: 'task',
      entityId: 't-1',
    });

    const okLetter = makeDeps({ convType: 'letter', letterRegistered: true, letterPublic: true });
    expect(await checkProjectFeedAccess(okLetter as never, 'c-letter', ACTOR)).toMatchObject({
      allowed: true,
      canJoin: true,
      entityType: 'letter',
      entityId: 'l-1',
    });
  });
});
