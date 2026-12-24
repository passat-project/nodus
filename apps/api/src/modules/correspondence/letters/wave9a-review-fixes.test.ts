import { describe, expect, it, vi } from 'vitest';
import { ErrorCode, Permission, type AuthUser, type CustomFieldKey } from '@nodus/contracts';

import { Prisma } from '../../../generated/prisma/client.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import { fieldSql, type ListSqlContext } from '../../../core/lists/list-ext-sql.js';
import { canManageRelations, letterAccessOf } from '../access/letter-access.js';
import { materializeLettersBySourceRef } from '../events/letter-formula-registry.helpers.js';
import { LetterFormulaTaskSourceHandler } from '../events/letter-formula-source.handler.js';
import { LetterStageMover } from '../workflow/letter-stage.mover.js';
import { journalFiltersSql } from './letter-journal-sql.js';
import { assertConfidentialRemovalAllowed } from './letter-mutation.helpers.js';
import { assertProjectMembersMasked } from './letter-outgoing.helpers.js';
import { LettersRelationService } from './letters-relation.service.js';

const REGISTRAR = {
  id: '11111111-1111-4111-8111-111111111111',
  permissions: [Permission.CORRESPONDENCE_REGISTER],
} as unknown as AuthUser;

const EMPLOYEE = {
  id: '22222222-2222-4222-8222-222222222222',
  permissions: [],
} as unknown as AuthUser;

const SECRET_PROJECT = '33333333-3333-4333-8333-333333333333';
const CF_PROJECT_ID = '44444444-4444-4444-8444-444444444444';

/** Регрессионные unit-тесты на замечания ревьюеров PR 9A (#1714). */
describe('PR 9A review fixes', () => {
  it('sec-1: assertProjectMembersMasked скрывает projectId, если проект скрыт от актёра', async () => {
    const projects = {
      assertMembersAllowed: vi.fn(async () => {
        throw new DomainException(
          ErrorCode.PROJECT_TASK_MEMBERS_INVALID,
          'Task members must be project participants (secret project)',
          { projectId: SECRET_PROJECT, userIds: [EMPLOYEE.id] },
        );
      }),
      viewScopeFor: vi.fn(async () => ({
        visibleProjectIds: [],
        hiddenProjectIds: [SECRET_PROJECT],
      })),
    };

    try {
      await assertProjectMembersMasked(
        projects as never,
        SECRET_PROJECT,
        [EMPLOYEE.id],
        undefined,
        EMPLOYEE,
      );
      expect.unreachable('должно выбросить DomainException');
    } catch (err) {
      expect(err).toBeInstanceOf(DomainException);
      const domain = err as DomainException;
      expect(domain.code).toBe(ErrorCode.PROJECT_TASK_MEMBERS_INVALID);
      expect(domain.message).not.toContain('secret');
      expect(domain.details).toEqual({ userIds: [EMPLOYEE.id] });
    }
  });

  it('sec-2: LettersRelationService.unlink отклоняет 404 снятие связи с недоступным конфиденциальным письмом', async () => {
    const visibleLetter = {
      id: 'l-vis',
      direction: 'incoming',
      systemState: 'active',
      registeredAt: new Date(),
      confidential: false,
      createdBy: REGISTRAR.id,
      registrarId: REGISTRAR.id,
      addresseeId: null,
      executorId: null,
      resolverId: null,
      signedById: null,
      deletedAt: null,
    };
    const hiddenConfidential = {
      ...visibleLetter,
      id: 'l-conf',
      confidential: true,
      registrarId: 'other-reg',
      createdBy: 'other-reg',
    };
    const repo = {
      findDetailById: vi.fn(async (id: string) =>
        id === 'l-vis' ? visibleLetter : hiddenConfidential,
      ),
      participants: vi.fn(async () => []),
    };
    const relations = {
      lockLetters: vi.fn(async () => undefined),
      relationById: vi.fn(async () => ({
        id: 'rel-1',
        letterId: 'l-vis',
        relatedLetterId: 'l-conf',
        kind: 'nested_in',
      })),
      unlinkRelation: vi.fn(async () => undefined),
    };
    const service = new LettersRelationService(
      repo as never,
      relations as never,
      { visibleRow: vi.fn(async () => visibleLetter) } as never,
      {} as never,
      { run: (cb: (tx: unknown) => Promise<unknown>) => cb({}) } as never,
      { emit: vi.fn() } as never,
    );

    await expect(service.unlink(REGISTRAR, 'l-vis', 'rel-1')).rejects.toMatchObject({
      code: ErrorCode.NOT_FOUND,
    });
    expect(relations.unlinkRelation).not.toHaveBeenCalled();
  });

  it('sec-3: cfFieldSql(project) маскирует JSONB-массивы скрытых проектов', () => {
    const ctx = {
      entity: 'letter',
      idExpr: Prisma.raw('l.id'),
      cfColumn: Prisma.raw('l.custom_fields'),
      defs: new Map([[CF_PROJECT_ID, { id: CF_PROJECT_ID, type: 'project', settings: {} }]]),
      systemExpr: {},
      systemPredicates: {},
      hiddenProjectIds: [SECRET_PROJECT],
    } as unknown as ListSqlContext;
    const sql = fieldSql(`cf.${CF_PROJECT_ID}` as CustomFieldKey, ctx);
    const rendered = sql.expr.strings.join('?');
    expect(rendered).toContain('jsonb_typeof(');
    expect(rendered).toContain('jsonb_array_elements_text');
  });

  it('sec-4: LetterStageMover.apply проверяет членство в секретном проекте при implicitPaperSign', async () => {
    const letters = { update: vi.fn(), findDetailById: vi.fn() };
    const projects = {
      assertMembersAllowed: vi.fn(async () => {
        throw new DomainException(
          ErrorCode.PROJECT_TASK_MEMBERS_INVALID,
          'Task members must be project participants (secret project)',
          { projectId: SECRET_PROJECT, userIds: [EMPLOYEE.id] },
        );
      }),
    };
    const mover = new LetterStageMover(
      letters as never,
      { emit: vi.fn() } as never,
      undefined,
      undefined,
      undefined,
      projects as never,
    );

    await expect(
      mover.apply(
        {} as never,
        {
          id: 'l-out',
          direction: 'outgoing',
          systemState: 'active',
          registeredAt: null,
          signedById: null,
          projectId: SECRET_PROJECT,
          counterpartyId: null,
          signerId: null,
        } as never,
        {
          id: 'st-reg',
          code: 'on_registration',
          name: 'На регистрацию',
          systemState: 'active',
        } as never,
        EMPLOYEE.id,
        { transitionId: 't-1', cause: 'transition' },
      ),
    ).rejects.toMatchObject({ code: ErrorCode.PROJECT_TASK_MEMBERS_INVALID });
    expect(letters.update).not.toHaveBeenCalled();
  });

  it('code-1: letterAccessOf разрешает canInvite канцелярии на подписанном конфиденциальном исходящем до регистрации', () => {
    const access = letterAccessOf(
      REGISTRAR,
      {
        direction: 'outgoing',
        createdBy: EMPLOYEE.id,
        registeredAt: null,
        systemState: 'active',
        addresseeId: null,
        registrarId: null,
        signedById: EMPLOYEE.id,
        confidential: true,
      },
      false,
    );
    expect(access.canInvite).toBe(true);
  });

  it('perf-2: LetterFormulaTaskSourceHandler ставит событие в BullMQ при готовой очереди', async () => {
    const queue = { isReady: vi.fn(() => true), enqueue: vi.fn(async () => undefined) };
    const txRunner = { run: vi.fn(), runRetryable: vi.fn() };
    const handler = new LetterFormulaTaskSourceHandler(
      txRunner as never,
      {} as never,
      {} as never,
      { setContext() {}, debug() {} } as never,
      undefined,
      queue as never,
    );
    const event = {
      id: 'e-1',
      type: 'task.updated',
      actorId: EMPLOYEE.id,
      payload: {
        taskId: '55555555-5555-4555-8555-555555555555',
        number: 7,
        audience: [],
        fields: ['title'],
      },
    } as never;

    await handler.handle(event);
    expect(queue.enqueue).toHaveBeenCalledWith(event);
    expect(txRunner.run).not.toHaveBeenCalled();
    expect(txRunner.runRetryable).not.toHaveBeenCalled();
  });

  it('sec-w2-1: сторонний регистратор на конфиденциальном письме не может править, управлять связями и снимать гриф', async () => {
    const confRow = {
      direction: 'incoming',
      createdBy: 'other-reg',
      registeredAt: new Date(),
      systemState: 'active',
      addresseeId: null,
      registrarId: 'other-reg',
      signedById: null,
      confidential: true,
    };
    const access = letterAccessOf(REGISTRAR, confRow, true);
    expect(access.canEdit).toBe(false);
    expect(canManageRelations(REGISTRAR, confRow)).toBe(false);
    await expect(
      assertConfidentialRemovalAllowed(
        {} as never,
        {} as never,
        REGISTRAR,
        'l-1',
        confRow as never,
      ),
    ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });
  });

  it('sec-w2-2: journalFiltersSql блокирует uppercase UUID скрытого проекта', () => {
    const clauses = journalFiltersSql(
      { projectId: SECRET_PROJECT.toUpperCase() } as never,
      undefined,
      [SECRET_PROJECT.toLowerCase()],
    );
    expect(clauses.map((c) => c.strings.join(''))).toEqual(['FALSE']);
  });

  it('perf-w2-1: materializeLettersBySourceRef не трогает letters без refFieldIds и использует GIN @>', async () => {
    const read = vi.fn(async (cb: (tx: unknown) => Promise<unknown>) =>
      cb({ $queryRaw: vi.fn(async () => []) }),
    );
    await materializeLettersBySourceRef(
      { read } as never,
      {} as never,
      ['type-1'],
      'task',
      'task-1',
      null,
      [],
    );
    expect(read).not.toHaveBeenCalled();

    let capturedSql = '';
    const readWithSql = vi.fn(async (cb: (tx: unknown) => Promise<unknown>) =>
      cb({
        $queryRaw: vi.fn(async (strings: TemplateStringsArray, ...vals: unknown[]) => {
          const flatten = (v: unknown): string => {
            if (v && typeof v === 'object' && 'strings' in v && 'values' in v) {
              const s = v as { strings: string[]; values: unknown[] };
              return s.strings
                .map((part, i) => part + (i < s.values.length ? flatten(s.values[i]) : ''))
                .join('');
            }
            return String(v);
          };
          capturedSql = strings
            .map((s, i) => s + (i < vals.length ? flatten(vals[i]) : ''))
            .join('');
          return [];
        }),
      }),
    );
    await materializeLettersBySourceRef(
      { read: readWithSql } as never,
      {} as never,
      ['type-1'],
      'task',
      'task-1',
      null,
      [CF_PROJECT_ID],
    );
    expect(readWithSql).toHaveBeenCalledTimes(1);
    expect(capturedSql).toContain('custom_fields @>');
    expect(capturedSql).not.toContain('jsonb_each');
  });
});
