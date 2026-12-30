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

const letterActor = (permissions: string[] = []): AuthUser => ({
  id: '11111111-1111-4111-8111-111111111111',
  email: 'u@nodus.by',
  displayName: 'Сотрудник',
  permissions,
});

describe('SearchVisibilityService: видимость писем (#464 security)', () => {
  it('незарегистрированное входящее доступно только канцелярии, даже при view_confidential', async () => {
    const svc = makeService();
    const confOnly = await svc.build(letterActor([Permission.CORRESPONDENCE_VIEW_CONFIDENTIAL]));
    const sqlConf = confOnly.sql.strings.join('?');
    // Разделение по direction гарантирует: входящее в «Новых» требует canRegister,
    // а ветка view_confidential применяется только к исходящим.
    expect(sqlConf).toContain("(doc.payload->>'direction') IS DISTINCT FROM 'outgoing'");
    expect(sqlConf).toContain("(doc.payload->>'direction') = 'outgoing'");
    expect(sqlConf).toContain("(doc.payload->>'draft') = 'false'");
    expect(sqlConf).toContain("(doc.payload->>'awaitingRegistration') = 'true'");

    const registrar = await svc.build(letterActor([Permission.CORRESPONDENCE_REGISTER]));
    const sqlReg = registrar.sql.strings.join('?');
    expect(sqlReg).toContain("(doc.payload->>'direction') IS DISTINCT FROM 'outgoing'");
  });
});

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
    // С #1264 списки UUID передаются единым массивом `${ids}::uuid[]` без взрыва числа bind-параметров.
    expect(mixed.sql.values).toContainEqual([SPACE_ALLOWED]);
    expect(mixed.sql.values.flat()).not.toContain(SPACE_FOREIGN);

    const foreignOnly = await service.build(actor, { spaceIds: [SPACE_FOREIGN] });
    expect(foreignOnly.readableKbSpaces).toEqual([]);
    expect(foreignOnly.sql.values.flat()).not.toContain(SPACE_FOREIGN);
    expect(foreignOnly.sql.sql).toContain("doc.acl_kind = 'kb' AND FALSE");
  });

  it('без spaceIds использует полный список доступных пользователю БЗ', async () => {
    const service = createService([SPACE_ALLOWED, SPACE_ALLOWED_2]);
    const res = await service.build(actor);
    expect(res.readableKbSpaces).toEqual([SPACE_ALLOWED, SPACE_ALLOWED_2]);
  });

  it('пересекает переданный conversationId с доступными беседами без оракула (#1264)', async () => {
    const CONV_ALLOWED = '33333333-3333-4333-8333-333333333333';
    const CONV_FOREIGN = '44444444-4444-4444-8444-444444444444';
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
    const chat = { readableConversationIds: vi.fn(async () => [CONV_ALLOWED]) };
    const kb = { readableSpaceIds: vi.fn(async () => []) };
    const service = new SearchVisibilityService(
      flags as never,
      tasks as never,
      projects as never,
      chat as never,
      kb as never,
    );

    const own = await service.build(actor, { conversationId: CONV_ALLOWED });
    expect(own.sql.values).toContainEqual([CONV_ALLOWED]);

    const foreign = await service.build(actor, { conversationId: CONV_FOREIGN });
    expect(foreign.sql.values.flat()).not.toContain(CONV_FOREIGN);
    expect(foreign.sql.sql).toContain("doc.acl_kind = 'conversation' AND FALSE");
  });

  it('строит pre-filter для сущности file строго через search_document_files и видимость родителя (#1833)', async () => {
    const PROJECT_ID = '55555555-5555-4555-8555-555555555555';
    const service = createService([SPACE_ALLOWED]);
    const res = await service.build(actor, { types: ['file'], projectId: PROJECT_ID });

    expect(res.enabledTypes).toContain('file');
    expect(res.sql.sql).toContain("doc.acl_kind = 'file'");
    expect(res.sql.sql).toContain('FROM search_document_files sdf');
    expect(res.sql.sql).toContain('parent.project_id =');
    expect(res.sql.values).toContain(PROJECT_ID);
    expect(res.parentSql.sql).toContain("parent.acl_kind = 'task'");
    expect(res.parentSql.sql).toContain("parent.acl_kind = 'conversation'");
  });

  it('применяет hiddenGate к ветке letter для неучастника закрытого проекта (#2038)', async () => {
    const HIDDEN_PROJECT = '66666666-6666-4666-8666-666666666666';
    const flags = { isEnabled: vi.fn(async () => true) };
    const tasks = { resolve: vi.fn(async () => null) };
    const projects = {
      viewScopeFor: vi.fn(async () => ({
        visibleProjectIds: [],
        hiddenProjectIds: [HIDDEN_PROJECT],
      })),
    };
    const chat = { readableConversationIds: vi.fn(async () => []) };
    const kb = { readableSpaceIds: vi.fn(async () => []) };
    const service = new SearchVisibilityService(
      flags as never,
      tasks as never,
      projects as never,
      chat as never,
      kb as never,
    );

    const res = await service.build(actor, { types: ['letter'] });
    expect(projects.viewScopeFor).toHaveBeenCalledWith(actor);
    expect(res.sql.sql).toContain("doc.acl_kind = 'letter'");
    expect(res.sql.sql).toContain('doc.project_id <> ALL(');
    expect(res.sql.values).toContainEqual([HIDDEN_PROJECT]);
  });
});
