import { describe, expect, it, vi } from 'vitest';

import { TaskFileAccess } from './task-file-access.provider.js';

const FILE_ID = '11111111-1111-4111-8111-111111111111';
const TASK_ID = '22222222-2222-4222-8222-222222222222';
const CREATOR_ID = '33333333-3333-4333-8333-333333333333';
const ASSIGNEE_ID = '44444444-4444-4444-8444-444444444444';
const COEXEC_ID = '55555555-5555-4555-8555-555555555555';
const OBSERVER_ID = '66666666-6666-4666-8666-666666666666';
const STRANGER_ID = '77777777-7777-4777-8777-777777777777';

const makeLink = (
  taskOver: Partial<Record<string, unknown>> = {},
  detachedAt: Date | null = null,
) => ({
  id: '88888888-8888-4888-8888-888888888888',
  taskId: TASK_ID,
  fileId: FILE_ID,
  uploadedById: COEXEC_ID,
  detachedAt,
  task: {
    id: TASK_ID,
    number: 10,
    title: 'Задача',
    systemState: 'in_progress',
    confidential: false,
    projectId: null,
    creatorId: CREATOR_ID,
    assigneeId: ASSIGNEE_ID,
    deletedAt: null,
    participants: [
      { userId: COEXEC_ID, role: 'coexecutor' },
      { userId: OBSERVER_ID, role: 'observer' },
    ],
    ...taskOver,
  },
});

function makeProvider(
  opts: {
    links?: ReturnType<typeof makeLink>[];
    visibleIds?: string[];
    secretProject?: boolean;
    flagEnabled?: boolean;
  } = {},
) {
  const attachments = {
    findByFile: vi.fn(async () => opts.links ?? [makeLink()]),
    findAllByFileIdsForStorage: vi.fn(async () => opts.links ?? [makeLink()]),
    findVisibleTaskIdsForFile: vi.fn(async () => opts.visibleIds ?? [TASK_ID]),
  };
  const viewers = {
    resolve: vi.fn(async ({ id, permissions }: { id: string; permissions: string[] }) => ({
      id,
      permissions,
      subordinateIds: [],
      visibleProjectIds: [],
      hiddenProjectIds: [],
    })),
  };
  const projectRights = {
    supplement: vi.fn(async (roles: Set<string>) => roles),
  };
  const membership = {
    effectivePermissions: vi.fn(async () => []),
  };
  const projects = {
    knowledgeStates: vi.fn(async (ids: string[]) => {
      const map = new Map<
        string,
        { status: string; visibility: 'open' | 'secret'; name: string }
      >();
      for (const id of ids) {
        map.set(id, {
          status: 'active',
          visibility: opts.secretProject ? 'secret' : 'open',
          name: 'P',
        });
      }
      return map;
    }),
  };
  const featureFlags = {
    isEnabled: vi.fn(async () => opts.flagEnabled ?? true),
  };

  return new TaskFileAccess(
    attachments as never,
    viewers as never,
    projectRights as never,
    membership as never,
    projects as never,
    featureFlags as never,
  );
}

describe('TaskFileAccess (#495, I-TF1/2/4/5)', () => {
  it('возвращает null, если файл не привязан ни к одной задаче', async () => {
    const provider = makeProvider({ links: [] });
    expect(await provider.check(FILE_ID, CREATOR_ID)).toBeNull();
  });

  it('чужой (в т.ч. бывший автор) получает deny: true, перекрывающий ownerId', async () => {
    const provider = makeProvider({ visibleIds: [] });
    expect(await provider.check(FILE_ID, STRANGER_ID)).toEqual({
      canView: false,
      canEdit: false,
      deny: true,
      textDenied: false,
    });
  });

  it('соисполнитель открытой задачи получает canEdit: true, immutable: false; наблюдатель и закрытая задача — immutable: true', async () => {
    const open = makeProvider();
    expect(await open.check(FILE_ID, COEXEC_ID)).toEqual({
      canView: true,
      canEdit: true,
      immutable: false,
      textDenied: false,
    });
    expect(await open.check(FILE_ID, OBSERVER_ID)).toEqual({
      canView: true,
      canEdit: false,
      immutable: true,
      textDenied: false,
    });

    const closed = makeProvider({ links: [makeLink({ systemState: 'closed' })] });
    expect(await closed.check(FILE_ID, CREATOR_ID)).toEqual({
      canView: true,
      canEdit: false,
      immutable: true,
      textDenied: false,
    });
  });

  it('выключенный флаг tasks, секретный проект и confidential закрывают OCR/текст', async () => {
    const disabled = makeProvider({ flagEnabled: false });
    expect(await disabled.check(FILE_ID, CREATOR_ID)).toMatchObject({
      canView: false,
      deny: true,
      textDenied: true,
    });

    const secret = makeProvider({
      links: [makeLink({ projectId: '99999999-9999-4999-8999-999999999999' })],
      secretProject: true,
    });
    expect(await secret.isTextDenied(FILE_ID)).toBe(true);

    const conf = makeProvider({ links: [makeLink({ confidential: true })] });
    expect(await conf.isTextDenied(FILE_ID)).toBe(true);
  });

  it('откреплённый файл (detachedAt != null) получает deny: true и textDenied: true поверх ownerId', async () => {
    const detached = makeProvider({ links: [makeLink({}, new Date())] });
    expect(await detached.check(FILE_ID, COEXEC_ID)).toEqual({
      canView: false,
      canEdit: false,
      deny: true,
      textDenied: true,
    });
    expect(await detached.isTextDenied(FILE_ID)).toBe(true);
  });

  it('textDeniedFileIds батчево выявляет detachedAt, deletedAt, confidential и секретные проекты', async () => {
    const OPEN_PROJ = '99999999-9999-4999-8999-999999999901';
    const SECRET_PROJ = '99999999-9999-4999-8999-999999999902';
    const F_OPEN = '11111111-1111-4111-8111-111111111101';
    const F_DETACHED = '11111111-1111-4111-8111-111111111102';
    const F_CONF = '11111111-1111-4111-8111-111111111103';
    const F_SECRET_PROJ = '11111111-1111-4111-8111-111111111104';
    const F_DELETED = '11111111-1111-4111-8111-111111111105';

    const links = [
      { ...makeLink({ projectId: OPEN_PROJ }), fileId: F_OPEN },
      { ...makeLink({ projectId: OPEN_PROJ }, new Date()), fileId: F_DETACHED },
      { ...makeLink({ confidential: true }), fileId: F_CONF },
      { ...makeLink({ projectId: SECRET_PROJ }), fileId: F_SECRET_PROJ },
      { ...makeLink({ deletedAt: new Date() }), fileId: F_DELETED },
    ];
    const attachments = {
      findByFile: vi.fn(async () => []),
      findAllByFileIdsForStorage: vi.fn(async () => links),
      findVisibleTaskIdsForFile: vi.fn(async () => []),
    };
    const projects = {
      knowledgeStates: vi.fn(
        async () =>
          new Map([
            [OPEN_PROJ, { status: 'active', visibility: 'open' as const, name: 'Open' }],
            [SECRET_PROJ, { status: 'active', visibility: 'secret' as const, name: 'Secret' }],
          ]),
      ),
    };
    const access = new TaskFileAccess(
      attachments as never,
      { resolve: vi.fn() } as never,
      { supplement: vi.fn() } as never,
      { effectivePermissions: vi.fn() } as never,
      projects as never,
    );

    expect(await access.textDeniedFileIds([])).toEqual(new Set());
    const denied = await access.textDeniedFileIds([
      F_OPEN,
      F_DETACHED,
      F_CONF,
      F_SECRET_PROJ,
      F_DELETED,
      F_OPEN,
    ]);
    expect(denied).toEqual(new Set([F_DETACHED, F_CONF, F_SECRET_PROJ, F_DELETED]));
    expect(attachments.findAllByFileIdsForStorage).toHaveBeenCalledWith(
      [F_OPEN, F_DETACHED, F_CONF, F_SECRET_PROJ, F_DELETED],
      undefined,
    );
  });

  it('учитывает nonPublicTaskTypeIds в isTextDenied, textDeniedFileIds и check (W3-25)', async () => {
    const PRIVATE_TYPE = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
    const PUBLIC_TYPE = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2';
    const F_PRIV = '11111111-1111-4111-8111-111111111201';
    const F_PUB = '11111111-1111-4111-8111-111111111202';

    const privLink = { ...makeLink({ typeId: PRIVATE_TYPE }), fileId: F_PRIV };
    const pubLink = { ...makeLink({ typeId: PUBLIC_TYPE }), fileId: F_PUB };
    const attachments = {
      findByFile: vi.fn(async (id: string) => (id === F_PRIV ? [privLink] : [pubLink])),
      findAllByFileIdsForStorage: vi.fn(async () => [privLink, pubLink]),
      findVisibleTaskIdsForFile: vi.fn(async () => [TASK_ID]),
    };
    const viewers = {
      resolve: vi.fn(async ({ id, permissions }: { id: string; permissions: string[] }) => ({
        id,
        permissions,
        subordinateIds: [],
        visibleProjectIds: [],
        hiddenProjectIds: [],
      })),
    };
    const catalog = {
      nonPublicTaskTypeIds: vi.fn(async () => [PRIVATE_TYPE]),
    };
    const access = new TaskFileAccess(
      attachments as never,
      viewers as never,
      { supplement: vi.fn(async (r: Set<string>) => r) } as never,
      { effectivePermissions: vi.fn(async () => []) } as never,
      undefined,
      undefined,
      catalog as never,
    );

    expect(await access.textDeniedFileIds([F_PRIV, F_PUB])).toEqual(new Set([F_PRIV]));
    expect(await access.isTextDenied(F_PRIV)).toBe(true);
    expect(await access.check(F_PRIV, COEXEC_ID)).toMatchObject({
      canView: true,
      textDenied: true,
    });
    expect(await access.check(F_PUB, COEXEC_ID)).toMatchObject({
      canView: true,
      textDenied: false,
    });
  });
});
