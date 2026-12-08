// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';

import { setCurrentUserId } from '../../../shared/lib/current-user-id.js';
import { draftKey } from './route-draft-storage.js';

afterEach(() => setCurrentUserId(null));

describe('draftKey — черновик маршрута на пользователя (#1331)', () => {
  it('разным пользователям — разные ключи, без сессии — anonymous', () => {
    setCurrentUserId('u1');
    const first = draftKey('wf-1');
    setCurrentUserId('u2');
    const second = draftKey('wf-1');
    setCurrentUserId(null);
    const anonymous = draftKey('wf-1');
    expect(first).toBe('nodus-workflow-draft-v2:u1:wf-1');
    expect(second).toBe('nodus-workflow-draft-v2:u2:wf-1');
    expect(anonymous).toBe('nodus-workflow-draft-v2:anonymous:wf-1');
  });
});
