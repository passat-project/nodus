// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import {
  EMPTY_UNREAD_BUCKETS,
  type ConversationListItem,
  type ProjectMessengerItem,
} from '@nodus/contracts';

import { useMessengerProjectSelection } from './messenger-project-selection.js';

function makeProject(id: string, name: string): ProjectMessengerItem {
  return {
    id,
    name,
    code: null,
    color: 'blue',
    closed: false,
    hasFolders: false,
    hasLetters: false,
    membersCount: 3,
    pinned: false,
    muted: false,
    unread: { ...EMPTY_UNREAD_BUCKETS },
    lastActivityAt: null,
    lastPreview: null,
  };
}

function makeTaskConversation(
  id: string,
  projectId: string,
  projectName: string,
): ConversationListItem {
  return {
    id,
    type: 'task',
    title: '№ 19937',
    avatarUrl: null,
    myRole: 'member',
    membersPreview: [],
    permissions: {},
    readOnly: false,
    project: { id: projectId, name: projectName, code: null, color: 'blue' },
  } as unknown as ConversationListItem;
}

describe('useMessengerProjectSelection — повторная пересылка и переключение проектов (#2052)', () => {
  const projectA = makeProject('p-smetny', 'Сметный отдел');
  const projectB = makeProject('p-miory', '10-25 Миоры');
  const taskConv = makeTaskConversation('c-19937', projectA.id, projectA.name);

  it('выбор проекта на десктопе вызывает onDesktopSelectProject и сохраняет выбор', () => {
    const onDesktopSelectProject = vi.fn();
    const { result } = renderHook(
      (props: { conversationId?: string; targetNavNonce?: number }) =>
        useMessengerProjectSelection({
          tab: 'projects',
          conversationId: props.conversationId,
          threadRootId: null,
          targetNavNonce: props.targetNavNonce ?? 0,
          active: props.conversationId ? taskConv : null,
          projectItems: [projectA, projectB],
          projectsLoading: false,
          isFiltered: false,
          isMobile: false,
          onDesktopSelectProject,
        }),
      { initialProps: { conversationId: taskConv.id, targetNavNonce: 0 } },
    );

    expect(result.current.activeProject?.id).toBe(projectA.id);

    act(() => result.current.selectProject(projectB));
    expect(result.current.activeProject?.id).toBe(projectB.id);
    expect(onDesktopSelectProject).toHaveBeenCalledWith(projectB.id);
  });

  it('увеличение targetNavNonce возвращает целевой проект даже при том же conversationId (#2052)', () => {
    const { result, rerender } = renderHook(
      (props: { conversationId?: string; targetNavNonce: number }) =>
        useMessengerProjectSelection({
          tab: 'projects',
          conversationId: props.conversationId,
          threadRootId: null,
          targetNavNonce: props.targetNavNonce,
          active: props.conversationId ? taskConv : null,
          projectItems: [projectA, projectB],
          projectsLoading: false,
          isFiltered: false,
          isMobile: false,
        }),
      { initialProps: { conversationId: taskConv.id, targetNavNonce: 0 } },
    );

    expect(result.current.activeProject?.id).toBe(projectA.id);

    // Пользователь вручную переключился на другой проект, но conversationId остался тем же.
    act(() => result.current.selectProject(projectB));
    expect(result.current.activeProject?.id).toBe(projectB.id);

    // Повторная пересылка в ту же задачу инкрементирует targetNavNonce — проект возвращается.
    rerender({ conversationId: taskConv.id, targetNavNonce: 1 });
    expect(result.current.activeProject?.id).toBe(projectA.id);
  });

  it('очистка conversationId сбрасывает lastNavTargetRef и initialProjectId удерживает выбранный проект', () => {
    const { result, rerender } = renderHook(
      (props: { conversationId?: string; initialProjectId?: string | null }) =>
        useMessengerProjectSelection({
          tab: 'projects',
          conversationId: props.conversationId,
          threadRootId: null,
          active: props.conversationId ? taskConv : null,
          projectItems: [projectA, projectB],
          projectsLoading: false,
          isFiltered: false,
          isMobile: false,
          initialProjectId: props.initialProjectId,
        }),
      {
        initialProps: {
          conversationId: undefined as string | undefined,
          initialProjectId: projectB.id,
        },
      },
    );

    expect(result.current.activeProject?.id).toBe(projectB.id);

    // Открытие беседы задачи переключает на её проект.
    rerender({ conversationId: taskConv.id, initialProjectId: projectB.id });
    expect(result.current.activeProject?.id).toBe(projectA.id);

    // Ручной уход на projectB + снятие conversationId сбрасывает lastNavTargetRef.
    act(() => result.current.selectProject(projectB));
    rerender({ conversationId: undefined, initialProjectId: projectB.id });
    expect(result.current.activeProject?.id).toBe(projectB.id);

    // Повторное открытие той же беседы (даже без targetNavNonce) снова переключает на projectA.
    rerender({ conversationId: taskConv.id, initialProjectId: projectB.id });
    expect(result.current.activeProject?.id).toBe(projectA.id);
  });
});
