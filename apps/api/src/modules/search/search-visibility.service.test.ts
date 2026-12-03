import { describe, expect, it, vi } from 'vitest';
import { Permission, type AuthUser } from '@nodus/contracts';

import { SearchVisibilityService } from './search-visibility.service.js';

/** Создаёт сервис видимости поиска с включённой корреспонденцией. */
function makeService() {
  return new SearchVisibilityService(
    { isEnabled: vi.fn(async (flag: string) => flag === 'correspondence') } as never,
    { resolve: vi.fn() } as never,
    { viewScopeFor: vi.fn() } as never,
    { readableConversationIds: vi.fn(async () => []) } as never,
    { readableSpaceIds: vi.fn(async () => []) } as never,
  );
}

const actor = (permissions: string[] = []): AuthUser => ({
  id: '11111111-1111-4111-8111-111111111111',
  email: 'u@nodus.by',
  displayName: 'Сотрудник',
  permissions,
});

describe('SearchVisibilityService: видимость писем (#464 security)', () => {
  it('незарегистрированное входящее доступно только канцелярии, даже при view_confidential', async () => {
    const svc = makeService();
    const confOnly = await svc.build(actor([Permission.CORRESPONDENCE_VIEW_CONFIDENTIAL]));
    const sqlConf = confOnly.sql.strings.join('?');
    // Разделение по direction гарантирует: входящее в «Новых» требует canRegister,
    // а ветка view_confidential применяется только к исходящим.
    expect(sqlConf).toContain("(doc.payload->>'direction') IS DISTINCT FROM 'outgoing'");
    expect(sqlConf).toContain("(doc.payload->>'direction') = 'outgoing'");
    expect(sqlConf).toContain("(doc.payload->>'draft') IS DISTINCT FROM 'true'");
    expect(sqlConf).toContain("(doc.payload->>'awaitingRegistration') = 'true'");

    const registrar = await svc.build(actor([Permission.CORRESPONDENCE_REGISTER]));
    const sqlReg = registrar.sql.strings.join('?');
    expect(sqlReg).toContain("(doc.payload->>'direction') IS DISTINCT FROM 'outgoing'");
  });
});
