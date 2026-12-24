import { Permission } from '@nodus/contracts';
import { describe, expect, it, vi } from 'vitest';

import { AiPrivacyContext } from '../../../core/privacy/ai-privacy-context.js';
import { resolveVisibleTaskIdsForChat } from './task-chat-can-view.helper.js';

const USER = { id: 'u-1', permissions: ['task.view'] as readonly string[] };
const OTHER = 'u-other';

interface TaskRowFixture {
  id: string;
  deletedAt?: Date | null;
  projectId?: string | null;
  confidential?: boolean;
  systemState?: string;
  typeId?: string;
  creatorId?: string;
  assigneeId?: string;
  participants?: { userId: string }[];
}

/** Собирает фикстуру строки задачи для узкого select `resolveVisibleTaskIdsForChat`. */
function makeRow(overrides: TaskRowFixture) {
  return {
    deletedAt: null,
    projectId: null,
    confidential: false,
    systemState: 'open',
    typeId: 'type-1',
    creatorId: OTHER,
    assigneeId: OTHER,
    participants: [],
    ...overrides,
  };
}

/** Собирает моки зависимостей для `resolveVisibleTaskIdsForChat`. */
function makeDeps(opts: {
  rows: ReturnType<typeof makeRow>[];
  visibility?: Record<string, 'open' | 'secret' | null>;
  roles?: Record<string, readonly string[]>;
  extraVisible?: string[];
  omitProjects?: boolean;
}) {
  const loadRows = vi.fn(async () => opts.rows);
  const reads = {
    visibleIds: vi.fn(async () => opts.extraVisible ?? []),
  };
  const viewers = {
    resolve: vi.fn(async (actor: { id: string; permissions: readonly string[] }) => ({
      id: actor.id,
      permissions: actor.permissions,
      subordinateIds: [],
      visibleProjectIds: [],
      hiddenProjectIds: [],
    })),
  };
  const projects = opts.omitProjects
    ? undefined
    : {
        visibilityOf: vi.fn(async (projectId: string) => opts.visibility?.[projectId] ?? null),
        rolesIn: vi.fn(async () => opts.roles ?? {}),
      };
  return {
    deps: {
      loadRows,
      reads: reads as never,
      viewers: viewers as never,
      projects: projects as never,
    },
    loadRows,
    reads,
    viewers,
    projects,
  };
}

describe('resolveVisibleTaskIdsForChat (#1714)', () => {
  it('fast-path прямого участника: без проекта и в открытом проекте — true без viewers.resolve и rolesIn', async () => {
    const { deps, viewers, projects } = makeDeps({
      rows: [
        makeRow({ id: 't-no-proj', creatorId: USER.id }),
        makeRow({ id: 't-open-assignee', projectId: 'p-open', assigneeId: USER.id }),
        makeRow({ id: 't-open-part', projectId: 'p-open', participants: [{ userId: USER.id }] }),
        makeRow({ id: 't-deleted', creatorId: USER.id, deletedAt: new Date() }),
      ],
      visibility: { 'p-open': 'open' },
    });

    const visible = await resolveVisibleTaskIdsForChat(
      deps,
      ['t-no-proj', 't-open-assignee', 't-open-part', 't-deleted'],
      USER,
    );

    expect([...visible].sort()).toEqual(['t-no-proj', 't-open-assignee', 't-open-part']);
    expect(projects?.visibilityOf).toHaveBeenCalledTimes(1);
    expect(projects?.visibilityOf).toHaveBeenCalledWith('p-open');
    expect(projects?.rolesIn).not.toHaveBeenCalled();
    expect(viewers.resolve).not.toHaveBeenCalled();
  });

  it('0-мс отзыв для закрытой задачи секретного проекта при исключении прямого участника из проекта', async () => {
    const { deps, viewers, projects } = makeDeps({
      rows: [
        makeRow({ id: 't-closed', projectId: 'p-sec', systemState: 'closed', assigneeId: USER.id }),
        makeRow({ id: 't-active', projectId: 'p-sec', systemState: 'open', assigneeId: USER.id }),
      ],
      visibility: { 'p-sec': 'secret' },
      roles: {},
    });

    const visible = await resolveVisibleTaskIdsForChat(deps, ['t-closed', 't-active'], USER);
    expect([...visible]).toEqual(['t-active']);
    expect(projects?.visibilityOf).toHaveBeenCalledWith('p-sec');
    expect(projects?.rolesIn).toHaveBeenCalledWith(USER.id, ['p-sec']);
    expect(viewers.resolve).not.toHaveBeenCalled();

    // Наличие роли в проекте или права PROJECT_VIEW_SECRET возвращает доступ к закрытой задаче.
    const withRole = makeDeps({
      rows: [
        makeRow({ id: 't-closed', projectId: 'p-sec', systemState: 'closed', creatorId: USER.id }),
      ],
      visibility: { 'p-sec': 'secret' },
      roles: { 'p-sec': ['participant'] },
    });
    expect(
      (await resolveVisibleTaskIdsForChat(withRole.deps, ['t-closed'], USER)).has('t-closed'),
    ).toBe(true);
    expect(withRole.viewers.resolve).not.toHaveBeenCalled();

    const withPerm = makeDeps({
      rows: [
        makeRow({ id: 't-closed', projectId: 'p-sec', systemState: 'closed', creatorId: USER.id }),
      ],
      visibility: { 'p-sec': 'secret' },
      roles: {},
    });
    expect(
      (
        await resolveVisibleTaskIdsForChat(withPerm.deps, ['t-closed'], {
          id: USER.id,
          permissions: [Permission.PROJECT_VIEW_SECRET],
        })
      ).has('t-closed'),
    ).toBe(true);
    expect(withPerm.projects?.rolesIn).not.toHaveBeenCalled();
  });

  it('fail-closed при visibility === null (проект недоступен/удалён или порт projects не передан)', async () => {
    const { deps, viewers } = makeDeps({
      rows: [
        makeRow({
          id: 't-active',
          projectId: 'p-missing',
          systemState: 'open',
          creatorId: USER.id,
        }),
      ],
      omitProjects: true,
    });
    const visible = await resolveVisibleTaskIdsForChat(deps, ['t-active'], USER);
    expect(visible.size).toBe(0);
    expect(viewers.resolve).not.toHaveBeenCalled();
  });

  it('AiPrivacyContext.shouldExcludeConfidential отсекает confidential и не-open проекты даже прямому участнику', async () => {
    const { deps, viewers, projects } = makeDeps({
      rows: [
        makeRow({ id: 't-conf', confidential: true, creatorId: USER.id }),
        makeRow({ id: 't-sec', projectId: 'p-sec', systemState: 'open', creatorId: USER.id }),
        makeRow({ id: 't-open', projectId: 'p-open', systemState: 'open', creatorId: USER.id }),
      ],
      visibility: { 'p-sec': 'secret', 'p-open': 'open' },
    });

    const visible = await AiPrivacyContext.run(true, () =>
      resolveVisibleTaskIdsForChat(deps, ['t-conf', 't-sec', 't-open'], {
        id: USER.id,
        permissions: [Permission.PROJECT_VIEW_SECRET],
      }),
    );

    expect([...visible]).toEqual(['t-open']);
    expect(projects?.rolesIn).not.toHaveBeenCalled();
    expect(viewers.resolve).not.toHaveBeenCalled();
  });

  it('не-прямые участники: конфиденциальные и чужие секретные отсекаются без viewers.resolve; остальные — одним кэшированным resolve', async () => {
    const { deps, viewers, reads } = makeDeps({
      rows: [
        makeRow({ id: 't-conf', confidential: true }),
        makeRow({ id: 't-sec-hidden', projectId: 'p-sec' }),
        makeRow({ id: 't-open-other', projectId: 'p-open' }),
      ],
      visibility: { 'p-sec': 'secret', 'p-open': 'open' },
      roles: {},
      extraVisible: ['t-open-other'],
    });

    const visible = await resolveVisibleTaskIdsForChat(
      deps,
      ['t-conf', 't-sec-hidden', 't-open-other'],
      USER,
    );

    expect([...visible]).toEqual(['t-open-other']);
    // Обычный кэшированный resolve без `freshProjects: true` и ровно для оставшейся задачи.
    expect(viewers.resolve).toHaveBeenCalledTimes(1);
    expect(viewers.resolve).toHaveBeenCalledWith(USER);
    expect(reads.visibleIds).toHaveBeenCalledTimes(1);
    expect(reads.visibleIds).toHaveBeenCalledWith(['t-open-other'], expect.any(Object));
  });
});
