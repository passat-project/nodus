import { describe, expect, it } from 'vitest';

import { toggleTabInGroup } from './card-tabs-actions.js';

const two = {
  groups: [
    { id: 'L', tabs: ['structure', 'tasks'], active: 'tasks' },
    { id: 'R', tabs: ['channel'], active: 'channel' },
  ],
};

describe('«+» области: вкладка в своей области (#1076)', () => {
  it('скрытая вкладка появляется в области своего «+», активной', () => {
    const next = toggleTabInGroup(two, ['history'], 'R', 'history')!;
    expect(next.groups[1]).toEqual({ id: 'R', tabs: ['channel', 'history'], active: 'history' });
    expect(next.hidden).toEqual([]);
  });

  it('вкладка соседней области переезжает, а не дублируется', () => {
    const next = toggleTabInGroup(two, [], 'R', 'tasks')!;
    expect(next.groups[0]).toEqual({ id: 'L', tabs: ['structure'], active: 'structure' });
    expect(next.groups[1]!.tabs).toEqual(['channel', 'tasks']);
  });

  it('снятая галочка скрывает; последнюю вкладку области не снять и не забрать', () => {
    const next = toggleTabInGroup(two, [], 'L', 'tasks')!;
    expect(next.groups[0]!.tabs).toEqual(['structure']);
    expect(next.hidden).toEqual(['tasks']);
    expect(toggleTabInGroup(two, [], 'R', 'channel')).toBeNull();
    expect(toggleTabInGroup(two, [], 'L', 'channel')).toBeNull();
  });
});
