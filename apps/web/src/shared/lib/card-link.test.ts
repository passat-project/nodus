// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';

import { cardLink } from './card-link.js';

describe('cardLink (#1961)', () => {
  it('строит канонический чистый путь для задачи, проекта и письма даже со страницы чата', () => {
    window.history.replaceState({}, '', '/chat/11111111-1111-4111-8111-111111111111');
    const taskId = '22222222-2222-4222-8222-222222222222';
    const projectId = '33333333-3333-4333-8333-333333333333';
    const letterId = '44444444-4444-4444-8444-444444444444';

    expect(cardLink({ kind: 'task', id: taskId })).toBe(
      `${window.location.origin}/tasks?cards=task:${taskId}`,
    );
    expect(cardLink({ kind: 'project', id: projectId })).toBe(
      `${window.location.origin}/projects?cards=project:${projectId}`,
    );
    expect(cardLink({ kind: 'letter', id: letterId })).toBe(
      `${window.location.origin}/letters?cards=letter:${letterId}`,
    );
  });

  it('для прочих карточек не приклеивает чужой /chat/<id> путь', () => {
    window.history.replaceState({}, '', '/chat/11111111-1111-4111-8111-111111111111');
    expect(cardLink({ kind: 'meeting', id: '55555555-5555-4555-8555-555555555555' })).toBe(
      `${window.location.origin}/?cards=meeting:55555555-5555-4555-8555-555555555555`,
    );
  });
});
