import { describe, expect, it } from 'vitest';
import { ui } from '@nodus/contracts';

import { groupsFromDefaultGroups } from '../../../shared/ui/entity-card/card-tabs-prefs.js';
import { PROJECT_DEFAULT_GROUPS, PROJECT_TAB_IDS, sideOfTab } from './project-tabs.js';

describe('вкладки карточки проекта', () => {
  it('системный порядок: «О проекте» после «Задач», «Структура» первой', () => {
    expect(PROJECT_TAB_IDS).toEqual([
      'structure',
      'tasks',
      'about',
      'kb',
      'chat',
      'channel',
      'members',
      'history',
    ]);
  });

  it('системная раскладка: «О проекте» отдельной областью слева', () => {
    const groups = groupsFromDefaultGroups(PROJECT_DEFAULT_GROUPS, {
      stableTabs: PROJECT_TAB_IDS,
    });
    expect(groups.map((group) => group.tabs)).toEqual([
      ['about'],
      ['structure', 'tasks', 'kb', 'chat', 'channel', 'members', 'history'],
    ]);
  });

  it('sideOfTab определяет сторону вкладки в соседней области и null в своей', () => {
    const state = {
      groups: [
        { id: 'left', tabs: ['about'], active: 'about' },
        { id: 'right', tabs: ['structure'], active: 'structure' },
      ],
      visited: {},
      focusGroupId: 'left',
    };
    expect(sideOfTab(state, 'right', 'about')).toBe(ui.projects.tabsSideLeft);
    expect(sideOfTab(state, 'left', 'structure')).toBe(ui.projects.tabsSideRight);
    expect(sideOfTab(state, 'left', 'about')).toBeNull();
    expect(sideOfTab(state, 'left', 'missing')).toBeNull();
  });
});
