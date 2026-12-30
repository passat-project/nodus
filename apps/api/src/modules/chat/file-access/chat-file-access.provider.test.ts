import { describe, expect, it, vi } from 'vitest';

import { ROLE_MEMBERSHIP_READER } from '../../../core/ports/role-membership.port.js';
import { PROJECT_CHAT_READER } from '../../projects/ports/project-reader.port.js';
import { TASK_CHAT_READER } from '../../tasks/ports/task-chat-reader.port.js';
import { ChatFileAccess } from './chat-file-access.provider.js';
import type { ChatFileConversationRow } from './chat-file-access.repository.js';

/**
 * AUD-004, #1711: вложение принадлежит беседе, а не автору. Если файл приложен к
 * живым сообщениям, а пользователь не участник ни одной из этих бесед,
 * контрибьютор даёт явное вето (`deny`) поверх владения файлом — иначе
 * исключённый из беседы автор продолжал открывать и править своё вложение.
 * Если хотя бы одна живая беседа с `fileId` закрыта или запрещает пользователю
 * публикацию (в т.ч. после пересылки в другую беседу), выставляется вето
 * `immutable: true` (только чтение).
 */
function setup(opts: {
  conversations?: string[];
  rows?: ChatFileConversationRow[];
  memberOf?: string[];
  claimed?: boolean;
  taskCanView?: (taskId: string, actor: { id: string; permissions: readonly string[] }) => boolean;
  projectCanView?: (
    projectId: string,
    actor: { id: string; permissions: readonly string[] },
  ) => boolean;
  permissions?: readonly string[];
  useModuleRef?: boolean;
}) {
  const memberSet = new Set(opts.memberOf ?? []);
  const defaultRows: ChatFileConversationRow[] = (opts.conversations ?? []).map((id) => ({
    conversationId: id,
    role: memberSet.has(id) ? 'member' : null,
    type: 'group',
    projectId: null,
    taskId: null,
    entityClosed: false,
    permissions: null,
  }));
  const repo = {
    liveConversationsByFileId: vi.fn(async () => opts.rows ?? defaultRows),
    hasAnyClaimedAttachment: vi.fn(async () => opts.claimed ?? false),
  };
  const taskChat = opts.taskCanView
    ? {
        canView: vi.fn(
          async (taskId: string, actor: { id: string; permissions: readonly string[] }) =>
            opts.taskCanView!(taskId, actor),
        ),
      }
    : undefined;
  const projectChat = {
    canView: vi.fn(
      async (projectId: string, actor: { id: string; permissions: readonly string[] }) =>
        opts.projectCanView ? opts.projectCanView(projectId, actor) : true,
    ),
  };
  const roles =
    opts.permissions !== undefined
      ? { effectivePermissions: vi.fn(async () => [...opts.permissions!]) }
      : undefined;
  const moduleRef = opts.useModuleRef
    ? {
        get: vi.fn((token: unknown) => {
          if (token === TASK_CHAT_READER) return taskChat;
          if (token === PROJECT_CHAT_READER) return projectChat;
          if (token === ROLE_MEMBERSHIP_READER) return roles;
          throw new Error('Unknown token');
        }),
      }
    : undefined;
  return {
    access: new ChatFileAccess(
      repo as never,
      undefined,
      opts.useModuleRef ? undefined : (taskChat as never),
      opts.useModuleRef ? undefined : (roles as never),
      moduleRef as never,
      opts.useModuleRef ? undefined : (projectChat as never),
    ),
    repo,
    taskChat,
    roles,
  };
}

describe('ChatFileAccess (#138, AUD-004, #1711)', () => {
  it('участник обычной открытой беседы — просмотр и правка', async () => {
    const { access, repo } = setup({ conversations: ['conv-1'], memberOf: ['conv-1'] });
    expect(await access.check('file-1', 'u1')).toEqual({ canView: true, canEdit: true });
    expect(repo.liveConversationsByFileId).toHaveBeenCalledWith('file-1', 'u1');
  });

  it('не-участник беседы вложения — явное вето (не только canView:false)', async () => {
    const { access } = setup({ conversations: ['conv-1'], memberOf: [] });
    expect(await access.check('file-1', 'u1')).toEqual({
      canView: false,
      canEdit: false,
      deny: true,
    });
  });

  it('файл в двух беседах: участник только одной — просмотр есть, правка закрыта вето immutable', async () => {
    const { access } = setup({ conversations: ['conv-1', 'conv-2'], memberOf: ['conv-2'] });
    expect(await access.check('file-1', 'u1')).toEqual({
      canView: true,
      canEdit: false,
      deny: true,
      immutable: true,
    });
  });

  it('файл приложен в две беседы, пользователь не участник ни одной — вето', async () => {
    const { access } = setup({ conversations: ['conv-1', 'conv-2'], memberOf: [] });
    expect(await access.check('file-1', 'u1')).toEqual({
      canView: false,
      canEdit: false,
      deny: true,
    });
  });

  it('участник read-only канала (post=admin, роль member) получает immutable вето даже после пересылки в Избранное', async () => {
    const { access } = setup({
      rows: [
        {
          conversationId: 'news-1',
          role: 'member',
          type: 'project_channel',
          projectId: null,
          entityClosed: false,
          permissions: {
            changeInfo: 'admin',
            addMembers: 'admin',
            removeMembers: 'admin',
            post: 'admin',
            manageSettings: 'owner',
          },
        },
        {
          conversationId: 'notes-u1',
          role: 'owner',
          type: 'direct',
          projectId: null,
          entityClosed: false,
          permissions: null,
        },
      ],
    });
    expect(await access.check('file-1', 'u1')).toEqual({
      canView: true,
      canEdit: false,
      deny: true,
      immutable: true,
    });
  });

  it('админ канала с post=admin получает canEdit=true, а в закрытой сущности (entityClosed) — immutable только чтение', async () => {
    const open = setup({
      rows: [
        {
          conversationId: 'news-1',
          role: 'admin',
          type: 'project_channel',
          projectId: null,
          entityClosed: false,
          permissions: {
            changeInfo: 'admin',
            addMembers: 'admin',
            removeMembers: 'admin',
            post: 'admin',
            manageSettings: 'owner',
          },
        },
      ],
    });
    expect(await open.access.check('file-1', 'u1')).toEqual({ canView: true, canEdit: true });

    const closed = setup({
      rows: [
        {
          conversationId: 'task-conv',
          role: 'owner',
          type: 'task',
          projectId: 'p1',
          entityClosed: true,
          permissions: null,
        },
      ],
    });
    expect(await closed.access.check('file-1', 'u1')).toEqual({
      canView: true,
      canEdit: false,
      deny: true,
      immutable: true,
    });
  });

  it('проектный канал с projectId не даёт canEdit напрямую (делегируется ProjectChannelFileAccess без immutable)', async () => {
    const { access } = setup({
      rows: [
        {
          conversationId: 'pchan-1',
          role: 'member',
          type: 'project_channel',
          projectId: 'p-1',
          entityClosed: false,
          permissions: null,
        },
      ],
    });
    expect(await access.check('file-1', 'u1')).toEqual({
      canView: true,
      canEdit: false,
      deny: true,
    });
  });

  it('незаклеймленная загрузка контекстом не считается — null (доступ по владению)', async () => {
    const { access, repo } = setup({ conversations: [], claimed: false });
    expect(await access.check('file-1', 'u1')).toBeNull();
    expect(repo.hasAnyClaimedAttachment).toHaveBeenCalledWith('file-1');
  });

  it('удалённое сообщение не возвращает исключённому владельцу доступ к файлу (SEC-19)', async () => {
    const { access, repo } = setup({ conversations: [], claimed: true });
    expect(await access.check('file-1', 'u1')).toEqual({
      canView: false,
      canEdit: false,
      deny: true,
    });
    expect(repo.hasAnyClaimedAttachment).toHaveBeenCalledWith('file-1');
  });

  it('беседа задачи с canView=false закрывает доступ к вложению с deny=true (#1714)', async () => {
    const { access, taskChat, roles } = setup({
      rows: [
        {
          conversationId: 'task-conv-1',
          role: 'member',
          type: 'task',
          projectId: 'p-secret',
          taskId: 'task-1',
          entityClosed: false,
          permissions: null,
        },
      ],
      taskCanView: () => false,
      permissions: ['task.view'],
    });
    expect(await access.check('file-1', 'u1')).toEqual({
      canView: false,
      canEdit: false,
      deny: true,
    });
    expect(roles?.effectivePermissions).toHaveBeenCalledWith('u1', undefined, { fresh: true });
    expect(taskChat?.canView).toHaveBeenCalledWith('task-1', {
      id: 'u1',
      permissions: ['task.view'],
    });
  });

  it('беседа задачи с canView=true сохраняет просмотр и правку (вкл. резолв через ModuleRef, #1714)', async () => {
    const { access, taskChat } = setup({
      rows: [
        {
          conversationId: 'task-conv-1',
          role: 'member',
          type: 'task',
          projectId: 'p-1',
          taskId: 'task-1',
          entityClosed: false,
          permissions: null,
        },
      ],
      taskCanView: () => true,
      permissions: ['task.view'],
      useModuleRef: true,
    });
    expect(await access.check('file-1', 'u1')).toEqual({ canView: true, canEdit: true });
    expect(taskChat?.canView).toHaveBeenCalledWith('task-1', {
      id: 'u1',
      permissions: ['task.view'],
    });
  });

  it('файл в потерянной задаче (canView=false) и открытой группе → только чтение с immutable=true (#1714)', async () => {
    const { access } = setup({
      rows: [
        {
          conversationId: 'task-conv-1',
          role: 'member',
          type: 'task',
          projectId: 'p-secret',
          taskId: 'task-1',
          entityClosed: false,
          permissions: null,
        },
        {
          conversationId: 'group-1',
          role: 'member',
          type: 'group',
          projectId: null,
          taskId: null,
          entityClosed: false,
          permissions: null,
        },
      ],
      taskCanView: () => false,
    });
    expect(await access.check('file-1', 'u1')).toEqual({
      canView: true,
      canEdit: false,
      deny: true,
      immutable: true,
    });
  });
});
