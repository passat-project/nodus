import { describe, expect, it, vi } from 'vitest';

import { ProjectChannelFileAccess } from './project-channel-file-access.js';
import type { ChatFileProjectChannelRow } from '../file-access/chat-file-access.repository.js';

/** Модульные тесты `ProjectChannelFileAccess` (#1711): право правки файлов в проектных каналах. */
describe('ProjectChannelFileAccess (#1711)', () => {
  function setup(opts: {
    chatEnabled?: boolean;
    channels?: ChatFileProjectChannelRow[];
    permissions?: string[];
    canPostIds?: string[];
  }) {
    const repo = {
      projectChannelsByFileId: vi.fn(async () => opts.channels ?? []),
    };
    const projectChat = {
      canView: vi.fn(async () => true),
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
      channels: [{ projectId: 'p-1', entityClosed: false, isMember: true }],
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

  it('возвращает immutable вето при отсутствии права canPost, закрытом канале или неучастии (защита от пересылки)', async () => {
    const noPost = setup({
      channels: [{ projectId: 'p-1', entityClosed: false, isMember: true }],
      canPostIds: [],
    });
    expect(await noPost.contributor.check('file-1', 'u-1')).toEqual({
      canView: false,
      canEdit: false,
      immutable: true,
    });

    const closed = setup({
      channels: [{ projectId: 'p-1', entityClosed: true, isMember: true }],
      canPostIds: ['p-1'],
    });
    expect(await closed.contributor.check('file-1', 'u-1')).toEqual({
      canView: false,
      canEdit: false,
      immutable: true,
    });

    const outsider = setup({
      channels: [{ projectId: 'p-1', entityClosed: false, isMember: false }],
      canPostIds: ['p-1'],
    });
    expect(await outsider.contributor.check('file-1', 'u-1')).toEqual({
      canView: false,
      canEdit: false,
      immutable: true,
    });
  });

  it('возвращает null, если файл не в проектных каналах или модуль chat выключен', async () => {
    const empty = setup({ channels: [] });
    expect(await empty.contributor.check('file-1', 'u-1')).toBeNull();
    expect(empty.roles.effectivePermissions).not.toHaveBeenCalled();

    const disabled = setup({
      chatEnabled: false,
      channels: [{ projectId: 'p-1', entityClosed: false, isMember: true }],
      canPostIds: ['p-1'],
    });
    expect(await disabled.contributor.check('file-1', 'u-1')).toBeNull();
    expect(disabled.repo.projectChannelsByFileId).not.toHaveBeenCalled();
  });
});
