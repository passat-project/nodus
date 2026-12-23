import { describe, expect, it } from 'vitest';
import type { ConversationListItem } from '@nodus/contracts';

import { canCreatePoll } from './conversations.js';

describe('canCreatePoll (#1793)', () => {
  it('в личной переписке 1:1 опросы недоступны', () => {
    expect(canCreatePoll({ type: 'direct' } as ConversationListItem)).toBe(false);
  });

  it('в группе и канале опросы доступны', () => {
    expect(canCreatePoll({ type: 'group' } as ConversationListItem)).toBe(true);
    expect(canCreatePoll({ type: 'project_channel' } as ConversationListItem)).toBe(true);
  });
});
