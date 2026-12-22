import { describe, expect, it, vi } from 'vitest';

import { ProjectChannelFileAccess } from './project-channel-file-access.js';

/** Модульные тесты `ProjectChannelFileAccess` (#1711): право правки файлов в проектных каналах. */
describe('ProjectChannelFileAccess (#1711)', () => {
  function setup(opts: {
    chatEnabled?: boolean;
    projectIds?: string[];
    permissions?: string[];
    canPostIds?: string[];
  }) {
    const repo = {
      projectChannelIdsForMemberFile: vi.fn(async () => opts.projectIds ?? []),
    };
    const projectChat = {
      canPost: vi.fn(async (projectId: string) => (opts.canPostIds ?? []).includes(projectId)),
    };
    const roles = {
      effectivePermissions: vi.fn(async () => opts.permissions ?? []),
    };
    const flags =
      opts.chatEnabled === undefined
        ? undefined
        : { isEnabled: vi.fn(async () => opts.chatEnabled!) };
    const contributor = new ProjectChannelFileAccess(
      repo as never,
      projectChat as never,
      roles as never,
      flags as never,
    );
    return { contributor, repo, projectChat, roles, flags };
  }

  it('выдаёт canView=true, canEdit=true участнику незакрытого проектного канала с правом canPost', async () => {
    const { contributor, roles, projectChat } = setup({
      projectIds: ['p-1'],
      permissions: ['project.channel.post'],
      canPostIds: ['p-1'],
    });

    expect(await contributor.check('file-1', 'u-1')).toEqual({ canView: true, canEdit: true });
    expect(roles.effectivePermissions).toHaveBeenCalledWith('u-1', undefined, { fresh: true });
    expect(projectChat.canPost).toHaveBeenCalledWith('p-1', {
      id: 'u-1',
      permissions: ['project.channel.post'],
    });
  });

  it('возвращает null, если у участника нет права публикации в проектном канале', async () => {
    const { contributor } = setup({ projectIds: ['p-1'], canPostIds: [] });
    expect(await contributor.check('file-1', 'u-1')).toBeNull();
  });

  it('возвращает null, если файл не в проектных каналах пользователя или модуль chat выключен', async () => {
    const empty = setup({ projectIds: [] });
    expect(await empty.contributor.check('file-1', 'u-1')).toBeNull();
    expect(empty.roles.effectivePermissions).not.toHaveBeenCalled();

    const disabled = setup({ chatEnabled: false, projectIds: ['p-1'], canPostIds: ['p-1'] });
    expect(await disabled.contributor.check('file-1', 'u-1')).toBeNull();
    expect(disabled.repo.projectChannelIdsForMemberFile).not.toHaveBeenCalled();
  });
});
