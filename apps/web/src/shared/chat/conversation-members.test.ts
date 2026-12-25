import { describe, expect, it } from 'vitest';
import type { ConversationListItem, ConversationMember } from '@nodus/contracts';

import {
  canAddMembers,
  canDeleteConversation,
  canLeaveConversation,
  canRemoveMembers,
  isRenamableConversation,
} from './conversations.js';
import { memberRowActions } from './conversation-members.js';

/** Матрица по умолчанию (changeInfo=admin, removeMembers=admin, manageSettings=owner). */
const conversation = {
  id: 'c1',
  myRole: 'owner',
  permissions: {
    changeInfo: 'admin',
    addMembers: 'member',
    removeMembers: 'admin',
    post: 'member',
    manageSettings: 'owner',
  },
} as ConversationListItem;

function member(id: string, role: ConversationMember['role']): ConversationMember {
  return {
    user: { id, displayName: `Имя ${id}`, avatarUrl: null },
    role,
    joinedAt: '2026-09-01T09:00:00Z',
  };
}

describe('memberRowActions (#186): меню строки участника по правам матрицы', () => {
  it('владелец видит все действия над модератором (снять модератора, удалить)', () => {
    const actions = memberRowActions({
      conversation,
      member: member('u-admin', 'admin'),
      meId: 'me',
    });
    expect(actions).toEqual({ makeAdmin: false, demoteAdmin: true, remove: true });
  });

  it('владелец назначает модератора из участника', () => {
    const actions = memberRowActions({ conversation, member: member('u-1', 'member'), meId: 'me' });
    expect(actions).toEqual({ makeAdmin: true, demoteAdmin: false, remove: true });
  });

  it('модератор (дефолт removeMembers=admin): удаляет участника, но не трогает модераторов и не назначает ролей (manageSettings=owner)', () => {
    const asAdmin = { ...conversation, myRole: 'admin' } as ConversationListItem;
    expect(
      memberRowActions({ conversation: asAdmin, member: member('u-1', 'member'), meId: 'me' }),
    ).toEqual({ makeAdmin: false, demoteAdmin: false, remove: true });
    expect(
      memberRowActions({ conversation: asAdmin, member: member('u-2', 'admin'), meId: 'me' }),
    ).toEqual({ makeAdmin: false, demoteAdmin: false, remove: false });
  });

  it('рядовой участник не видит меню вовсе', () => {
    const asMember = { ...conversation, myRole: 'member' } as ConversationListItem;
    const actions = memberRowActions({
      conversation: asMember,
      member: member('u-1', 'member'),
      meId: 'me',
    });
    expect(actions).toEqual({ makeAdmin: false, demoteAdmin: false, remove: false });
  });

  it('своя строка и строка владельца — без действий', () => {
    expect(memberRowActions({ conversation, member: member('me', 'owner'), meId: 'me' })).toEqual({
      makeAdmin: false,
      demoteAdmin: false,
      remove: false,
    });
    expect(
      memberRowActions({ conversation, member: member('u-owner', 'owner'), meId: 'me' }),
    ).toEqual({ makeAdmin: false, demoteAdmin: false, remove: false });
  });

  it('канал С проектом: ручного исключения нет — состав ведёт проект (AUD-003)', () => {
    const asChannel = {
      ...conversation,
      type: 'project_channel',
      project: { id: 'p1', code: null, name: 'Проект', color: 'blue' },
    } as ConversationListItem;
    expect(
      memberRowActions({ conversation: asChannel, member: member('u-1', 'member'), meId: 'me' }),
    ).toEqual({ makeAdmin: true, demoteAdmin: false, remove: false });
  });

  it('канал БЕЗ проекта («Новости компании»): исключение по матрице прав (AUD-003)', () => {
    const asNews = {
      ...conversation,
      type: 'project_channel',
      project: null,
    } as ConversationListItem;
    expect(
      memberRowActions({ conversation: asNews, member: member('u-1', 'member'), meId: 'me' }),
    ).toEqual({ makeAdmin: true, demoteAdmin: false, remove: true });
  });

  it('системные корпоративные чаты (#1590): состав автоматический, добавление/исключение/переименование скрыты', () => {
    for (const systemKey of ['company_news', 'company_general'] as const) {
      const sysConv = {
        ...conversation,
        type: systemKey === 'company_news' ? 'project_channel' : 'group',
        project: null,
        systemKey,
      } as ConversationListItem;
      expect(canAddMembers(sysConv)).toBe(false);
      expect(canRemoveMembers(sysConv)).toBe(false);
      expect(isRenamableConversation(sysConv)).toBe(false);
      expect(
        memberRowActions({ conversation: sysConv, member: member('u-1', 'member'), meId: 'me' }),
      ).toEqual({ makeAdmin: true, demoteAdmin: false, remove: false });
    }
  });

  it('canLeaveConversation (#1687): разрешён только для обычных групп и каналов без проекта и systemKey', () => {
    expect(canLeaveConversation({ ...conversation, type: 'group', systemKey: null })).toBe(true);
    expect(
      canLeaveConversation({
        ...conversation,
        type: 'project_channel',
        project: null,
        systemKey: null,
      }),
    ).toBe(true);
    expect(
      canLeaveConversation({
        ...conversation,
        type: 'project_channel',
        project: { id: 'p-1', code: 'P', name: 'П' },
      } as ConversationListItem),
    ).toBe(false);
    expect(canLeaveConversation({ ...conversation, type: 'direct' })).toBe(false);
    expect(canLeaveConversation({ ...conversation, type: 'task' })).toBe(false);
    expect(canLeaveConversation({ ...conversation, type: 'letter' })).toBe(false);
    expect(
      canLeaveConversation({ ...conversation, type: 'group', systemKey: 'company_general' }),
    ).toBe(false);
  });

  it('canDeleteConversation (#1688, #1876): core.admin — direct (не заметки), group, ручной канал; владелец — только ручные group и канал', () => {
    const adminPerms = ['core.admin'];
    const peerDirect = {
      ...conversation,
      type: 'direct',
      membersPreview: [{ id: 'peer', displayName: 'Коллега' }],
    } as ConversationListItem;
    const notesDirect = {
      ...conversation,
      type: 'direct',
      membersPreview: [{ id: 'me', displayName: 'Я' }],
    } as ConversationListItem;
    const manualGroup = {
      ...conversation,
      type: 'group',
      systemKey: null,
      myRole: 'member',
    } as ConversationListItem;
    const manualChannel = {
      ...conversation,
      type: 'project_channel',
      project: null,
      systemKey: null,
      myRole: 'member',
    } as ConversationListItem;
    const projectChannel = {
      ...conversation,
      type: 'project_channel',
      project: { id: 'p-1', code: 'P', name: 'П' },
    } as ConversationListItem;
    const systemGroup = {
      ...conversation,
      type: 'group',
      systemKey: 'company_general',
    } as ConversationListItem;

    // Администратор портала — прежние правила (#1688).
    expect(canDeleteConversation(peerDirect, adminPerms, 'me')).toBe(true);
    expect(canDeleteConversation(peerDirect, ['chat.moderate'], 'me')).toBe(false);
    expect(canDeleteConversation(notesDirect, adminPerms, 'me')).toBe(false);
    expect(canDeleteConversation(manualGroup, adminPerms, 'me')).toBe(true);
    expect(canDeleteConversation(manualChannel, adminPerms, 'me')).toBe(true);
    expect(canDeleteConversation(projectChannel, adminPerms, 'me')).toBe(false);
    expect(canDeleteConversation(systemGroup, adminPerms, 'me')).toBe(false);
    expect(canDeleteConversation({ ...conversation, type: 'task' }, adminPerms, 'me')).toBe(false);

    // Владелец беседы — только обычные группа и ручной канал (#1876).
    const ownerGroup = { ...manualGroup, myRole: 'owner' } as ConversationListItem;
    const ownerChannel = { ...manualChannel, myRole: 'owner' } as ConversationListItem;
    expect(canDeleteConversation(ownerGroup, [], 'me')).toBe(true);
    expect(canDeleteConversation(ownerGroup, ['chat.moderate'], 'me')).toBe(true);
    expect(canDeleteConversation(ownerChannel, [], 'me')).toBe(true);
    expect(canDeleteConversation({ ...ownerGroup, myRole: 'admin' }, [], 'me')).toBe(false);
    expect(canDeleteConversation({ ...ownerGroup, myRole: 'member' }, [], 'me')).toBe(false);
    expect(canDeleteConversation({ ...peerDirect, myRole: 'owner' }, [], 'me')).toBe(false);
    expect(canDeleteConversation({ ...notesDirect, myRole: 'owner' }, [], 'me')).toBe(false);
    expect(canDeleteConversation({ ...systemGroup, myRole: 'owner' }, [], 'me')).toBe(false);
    expect(canDeleteConversation({ ...projectChannel, myRole: 'owner' }, [], 'me')).toBe(false);
    expect(canDeleteConversation({ ...manualGroup, type: 'task', myRole: 'owner' }, [], 'me')).toBe(
      false,
    );
    expect(
      canDeleteConversation({ ...manualGroup, type: 'letter', myRole: 'owner' }, [], 'me'),
    ).toBe(false);
    expect(
      canDeleteConversation({ ...manualGroup, type: 'project_chat', myRole: 'owner' }, [], 'me'),
    ).toBe(false);
    expect(
      canDeleteConversation({ ...manualGroup, type: 'project_node', myRole: 'owner' }, [], 'me'),
    ).toBe(false);
  });
});
