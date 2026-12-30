import { describe, expect, it, vi } from 'vitest';
import { Permission, type AuthUser } from '@nodus/contracts';

import { resolveLetterUpdateConfidential } from './letter-mutation.helpers.js';
import type { LetterDetailRow } from './letter-row.js';
import { LettersQueryService } from './letters-query.service.js';

const LETTER_ID = '00000000-0000-4000-8000-000000000401';
const SECRET_PROJECT = '00000000-0000-4000-8000-000000000477';
const REGISTRAR = {
  id: '00000000-0000-4000-8000-000000000402',
  displayName: 'Канцелярия',
  permissions: [Permission.CORRESPONDENCE_REGISTER],
} as unknown as AuthUser;
const OUTSIDER = {
  id: '00000000-0000-4000-8000-000000000409',
  displayName: 'Посторонний',
  permissions: [],
} as unknown as AuthUser;

const makeRow = (overrides: Partial<LetterDetailRow> = {}): LetterDetailRow =>
  ({
    id: LETTER_ID,
    typeId: '00000000-0000-4000-8000-000000000499',
    registeredAt: new Date('2026-12-20T10:00:00.000Z'),
    addresseeId: null,
    counterpartyId: null,
    signerId: null,
    theirNumber: null,
    theirDate: null,
    subject: 'Секретное письмо',
    receiptMethodId: null,
    projectId: SECRET_PROJECT,
    responseDeadline: null,
    customFields: {},
    deletedAt: null,
    registrarId: REGISTRAR.id,
    confidential: false,
    direction: 'incoming',
    systemState: 'active',
    ...overrides,
  }) as unknown as LetterDetailRow;

/** Тесты автоконфиденциальности и скрытия писем закрытых проектов (#2038). */
describe('Письма закрытых проектов (#2038)', () => {
  it('resolveLetterUpdateConfidential автоматически включает confidential при привязке к закрытому проекту', async () => {
    const repo = { replyTo: vi.fn(async () => null) };
    const validator = { isSecretProject: vi.fn(async () => true) };

    const res = await resolveLetterUpdateConfidential(
      { repo: repo as never, validator: validator as never },
      {} as never,
      REGISTRAR,
      LETTER_ID,
      makeRow({ confidential: false, projectId: null }),
      SECRET_PROJECT,
      undefined,
    );

    expect(res).toEqual({ effectiveConfidential: true, confidentialChanged: true });
  });

  it('resolveLetterUpdateConfidential запрещает снятие confidential=false для письма в закрытом проекте', async () => {
    const repo = { replyTo: vi.fn(async () => null) };
    const validator = { isSecretProject: vi.fn(async () => true) };

    await expect(
      resolveLetterUpdateConfidential(
        { repo: repo as never, validator: validator as never },
        {} as never,
        REGISTRAR,
        LETTER_ID,
        makeRow({ confidential: true, projectId: SECRET_PROJECT }),
        SECRET_PROJECT,
        false,
      ),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('LettersQueryService.visibleRow скрывает письмо закрытого проекта от неучастника (404 без оракула)', async () => {
    const repo = {
      findDetailById: vi.fn(async () =>
        makeRow({ confidential: false, projectId: SECRET_PROJECT }),
      ),
      participants: vi.fn(async () => []),
    };
    const projects = {
      viewScopeFor: vi.fn(async () => ({
        visibleProjectIds: [],
        hiddenProjectIds: [SECRET_PROJECT],
      })),
    };
    const query = new LettersQueryService(
      repo as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      projects as never,
    );

    await expect(query.visibleRow(OUTSIDER, LETTER_ID)).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });
});
