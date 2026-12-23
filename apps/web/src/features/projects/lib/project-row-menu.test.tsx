import { describe, expect, it, vi } from 'vitest';
import { ui, type ProjectListItem } from '@nodus/contracts';

import { buildProjectRowMenu } from './project-row-menu.js';

function makeProject(overrides: Partial<ProjectListItem> = {}): ProjectListItem {
  return {
    id: 'p1',
    code: null,
    name: 'Проект 1',
    color: 'blue',
    manager: null,
    assistants: [],
    myMembership: { manager: false, assistant: false, participant: true, observer: false },
    visibility: 'open',
    status: 'active',
    workflowId: '51000000-0000-4000-8000-000000000001',
    stage: {
      id: '51000000-0000-4000-8100-000000000001',
      name: 'В работе',
      order: 0,
      systemState: 'active',
      color: 'neutral',
      outcome: null,
    },
    archivedAt: null,
    type: null,
    portfolio: null,
    client: null,
    membersCount: 1,
    membersPreview: [],
    endDate: null,
    activityAt: '2026-12-20T10:00:00.000Z',
    isPinned: false,
    pinnedAt: null,
    ...overrides,
  };
}

describe('buildProjectRowMenu', () => {
  it('добавляет «Закрепить проект» и «Открепить проект» в меню строки', () => {
    const onTogglePin = vi.fn();
    const unpinned = makeProject({ isPinned: false });
    const pinned = makeProject({ isPinned: true });

    const menu1 = buildProjectRowMenu({
      project: unpinned,
      openCard: vi.fn(),
      canManageAny: false,
      onTogglePin,
      onArchive: vi.fn(),
      onUnarchive: vi.fn(),
    });
    const pinItem = menu1.find((item) => item.id === 'pin');
    expect(pinItem?.label).toBe(ui.projects.pinProject);
    pinItem?.onSelect();
    expect(onTogglePin).toHaveBeenCalledWith(unpinned);

    const menu2 = buildProjectRowMenu({
      project: pinned,
      openCard: vi.fn(),
      canManageAny: false,
      onTogglePin,
      onArchive: vi.fn(),
      onUnarchive: vi.fn(),
    });
    expect(menu2.find((item) => item.id === 'pin')?.label).toBe(ui.projects.unpinProject);
  });
});
