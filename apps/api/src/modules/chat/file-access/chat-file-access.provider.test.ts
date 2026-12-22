import { describe, expect, it, vi } from 'vitest';

import { ChatFileAccess } from './chat-file-access.provider.js';
import type { ChatFileMemberConversationRow } from './chat-file-access.repository.js';

/**
 * AUD-004, #1711: вложение принадлежит беседе, а не автору. Если файл приложен к
 * живым сообщениям, а пользователь не участник ни одной из этих бесед,
 * контрибьютор даёт явное вето (`deny`) поверх владения файлом — иначе
 * исключённый из беседы автор продолжал открывать и править своё вложение.
 * Право редактирования (`canEdit: true`) выдаётся только в незакрытой беседе
 * с фактическим правом публикации (`permissions.post`).
 */
function setup(opts: {
  conversations: string[];
  memberRows?: ChatFileMemberConversationRow[];
  memberOf?: string[];
  claimed?: boolean;
}) {
  const defaultRows: ChatFileMemberConversationRow[] = (opts.memberOf ?? []).map((id) => ({
    conversationId: id,
    role: 'member',
    type: 'group',
    projectId: null,
    entityClosed: false,
    permissions: null,
  }));
  const repo = {
    conversationIdsByFileId: vi.fn(async () => opts.conversations),
    hasAnyClaimedAttachment: vi.fn(async () => opts.claimed ?? false),
    memberConversationsByFileId: vi.fn(async () => opts.memberRows ?? defaultRows),
  };
  return { access: new ChatFileAccess(repo as never), repo };
}

describe('ChatFileAccess (#138, AUD-004, #1711)', () => {
  it('участник обычной открытой беседы — просмотр и правка', async () => {
    const { access, repo } = setup({ conversations: ['conv-1'], memberOf: ['conv-1'] });
    expect(await access.check('file-1', 'u1')).toEqual({ canView: true, canEdit: true });
    expect(repo.memberConversationsByFileId).toHaveBeenCalledWith('file-1', 'u1');
  });

  it('не-участник беседы вложения — явное вето (не только canView:false)', async () => {
    const { access } = setup({ conversations: ['conv-1'], memberOf: [] });
    expect(await access.check('file-1', 'u1')).toEqual({
      canView: false,
      canEdit: false,
      deny: true,
    });
  });

  it('файл приложен в две беседы: участник одной — доступ есть', async () => {
    const { access } = setup({ conversations: ['conv-1', 'conv-2'], memberOf: ['conv-2'] });
    expect(await access.check('file-1', 'u1')).toEqual({ canView: true, canEdit: true });
  });

  it('файл приложен в две беседы, пользователь не участник ни одной — вето', async () => {
    const { access } = setup({ conversations: ['conv-1', 'conv-2'], memberOf: [] });
    expect(await access.check('file-1', 'u1')).toEqual({
      canView: false,
      canEdit: false,
      deny: true,
    });
  });

  it('участник read-only канала (post=admin, роль member) получает canView=true, canEdit=false, deny=true', async () => {
    const { access } = setup({
      conversations: ['news-1'],
      memberRows: [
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
      ],
    });
    expect(await access.check('file-1', 'u1')).toEqual({
      canView: true,
      canEdit: false,
      deny: true,
    });
  });

  it('админ канала с post=admin получает canEdit=true, а в закрытой сущности (entityClosed) — только чтение', async () => {
    const open = setup({
      conversations: ['news-1'],
      memberRows: [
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
      conversations: ['task-conv'],
      memberRows: [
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
    });
  });

  it('проектный канал с projectId не даёт canEdit напрямую (делегируется ProjectChannelFileAccess)', async () => {
    const { access } = setup({
      conversations: ['pchan-1'],
      memberRows: [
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
    expect(repo.memberConversationsByFileId).not.toHaveBeenCalled();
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
});
