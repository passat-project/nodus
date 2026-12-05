import { describe, expect, it, vi } from 'vitest';
import { Permission, type AuthUser } from '@nodus/contracts';

import { SearchVisibilityService } from './search-visibility.service.js';

const SPACE_ALLOWED = '11111111-1111-4111-8111-111111111111';
const SPACE_ALLOWED_2 = '22222222-2222-4222-8222-222222222222';
const SPACE_FOREIGN = '99999999-9999-4999-8999-999999999999';

const actor: AuthUser = {
  id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  email: 'user@nodus.by',
  displayName: 'Иван Иванов',
  permissions: [Permission.DIRECTORY_READ],
};

function createService(readableSpaces: string[]) {
  const flags = { isEnabled: vi.fn(async () => true) };
  const tasks = {
    resolve: vi.fn(async () => ({
      deciderTaskIds: [],
      pressTaskIds: [],
      subordinateIds: [],
      viewAll: false,
    })),
  };
  const projects = {
    viewScopeFor: vi.fn(async () => ({ visibleProjectIds: [], hiddenProjectIds: [] })),
  };
  const chat = { readableConversationIds: vi.fn(async () => []) };
  const kb = { readableSpaceIds: vi.fn(async () => readableSpaces) };
  return new SearchVisibilityService(
    flags as never,
    tasks as never,
    projects as never,
    chat as never,
    kb as never,
  );
}

describe('SearchVisibilityService: pre-filter spaceIds (#1250)', () => {
  it('пересекает переданные spaceIds с доступными базами знаний и отбрасывает чужой UUID', async () => {
    const service = createService([SPACE_ALLOWED, SPACE_ALLOWED_2]);

    const mixed = await service.build(actor, { spaceIds: [SPACE_ALLOWED, SPACE_FOREIGN] });
    expect(mixed.readableKbSpaces).toEqual([SPACE_ALLOWED]);
    expect(mixed.sql.values).toContain(SPACE_ALLOWED);
    expect(mixed.sql.values).not.toContain(SPACE_FOREIGN);

    const foreignOnly = await service.build(actor, { spaceIds: [SPACE_FOREIGN] });
    expect(foreignOnly.readableKbSpaces).toEqual([]);
    expect(foreignOnly.sql.values).not.toContain(SPACE_FOREIGN);
    expect(foreignOnly.sql.sql).toContain("doc.acl_kind = 'kb' AND FALSE");
  });

  it('без spaceIds использует полный список доступных пользователю БЗ', async () => {
    const service = createService([SPACE_ALLOWED, SPACE_ALLOWED_2]);
    const res = await service.build(actor);
    expect(res.readableKbSpaces).toEqual([SPACE_ALLOWED, SPACE_ALLOWED_2]);
  });
});
