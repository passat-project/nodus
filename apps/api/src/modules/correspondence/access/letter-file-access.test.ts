import { Permission } from '@nodus/contracts';
import { describe, expect, it, vi } from 'vitest';

import { LetterFileAccess } from './letter-file-access.js';

const REGISTERED = [
  { registeredAt: new Date('2026-10-01T08:00:00.000Z'), deletedAt: null, confidential: false },
];
const UNREGISTERED = [{ registeredAt: null, deletedAt: null, confidential: false }];
const TOMBSTONE = [
  {
    registeredAt: new Date('2026-10-01T08:00:00.000Z'),
    deletedAt: new Date(),
    confidential: false,
  },
];
const CONFIDENTIAL = [
  {
    registeredAt: new Date('2026-10-01T08:00:00.000Z'),
    deletedAt: null,
    confidential: true,
    registrarId: 'registrar',
    addresseeId: 'addressee',
    participants: ['guest'],
  },
];

type Row = {
  registeredAt: Date | null;
  deletedAt: Date | null;
  confidential?: boolean;
  projectId?: string | null;
};

function setup(
  letters: Row[],
  permissions: string[],
  projectVisibilities?: Record<string, 'open' | 'secret'>,
) {
  const repo = { visibilityByFile: vi.fn(async () => letters) };
  const membership = { effectivePermissions: vi.fn(async () => permissions) };
  const projects = projectVisibilities
    ? {
        knowledgeStates: vi.fn(async (ids: string[]) => {
          const map = new Map<
            string,
            { status: string; visibility: 'open' | 'secret'; name: string }
          >();
          for (const id of ids) {
            const vis = projectVisibilities[id];
            if (vis) map.set(id, { status: 'active', visibility: vis, name: 'P' });
          }
          return map;
        }),
      }
    : undefined;
  return {
    access: new LetterFileAccess(repo as never, membership as never, undefined, projects as never),
    repo,
    membership,
  };
}

describe('LetterFileAccess (#55, B5; #461 конфиденциальность и надгробия)', () => {
  it('файл зарегистрированного письма виден всем, правка запрещена', async () => {
    const { access } = setup(REGISTERED, []);
    expect(await access.check('file-1', 'u1')).toEqual({
      canView: true,
      canEdit: false,
      immutable: true,
      textDenied: false,
    });
  });

  it('файл незарегистрированного письма — только держателю регистрации', async () => {
    const employee = setup(UNREGISTERED, []);
    expect(await employee.access.check('file-1', 'u1')).toEqual({
      canView: false,
      canEdit: false,
      deny: true,
      textDenied: false,
    });
    const registrar = setup(UNREGISTERED, [Permission.CORRESPONDENCE_REGISTER]);
    expect(await registrar.access.check('file-1', 'u1')).toEqual({
      canView: true,
      canEdit: false,
      immutable: true,
      textDenied: false,
    });
  });

  it('конфиденциальное: участник видит, чужой получает ВЕТО (не только false)', async () => {
    const outsider = setup(CONFIDENTIAL, []);
    // deny — чтобы владение файлом (ownerId загрузившего) не обходило круг
    // участников в движке просмотра офиса. textDenied — текст такого письма
    // не читает ИИ ни при каком режиме (#922, граница эпика #889).
    expect(await outsider.access.check('file-1', 'u1')).toEqual({
      canView: false,
      canEdit: false,
      deny: true,
      textDenied: true,
    });
    const participant = setup(CONFIDENTIAL, []);
    expect(await participant.access.check('file-1', 'guest')).toEqual({
      canView: true,
      canEdit: false,
      immutable: true,
      textDenied: true,
    });
    const addressee = setup(CONFIDENTIAL, []);
    expect((await addressee.access.check('file-1', 'addressee'))?.canView).toBe(true);
  });

  it('надгробие: файл удалённого письма закрыт для всех, включая канцелярию', async () => {
    const { access } = setup(TOMBSTONE, [Permission.CORRESPONDENCE_REGISTER]);
    expect(await access.check('file-1', 'u1')).toEqual({
      canView: false,
      canEdit: false,
      deny: true,
    });
  });

  it('файл вне писем — null (вклад контрибьютора отсутствует)', async () => {
    const { access, membership } = setup([], []);
    expect(await access.check('file-1', 'u1')).toBeNull();
    expect(membership.effectivePermissions).not.toHaveBeenCalled();
  });

  it('check для письма секретного проекта выставляет textDenied: true (и fail-closed без state)', async () => {
    const secretProjectLetter: Row[] = [
      {
        registeredAt: new Date('2026-10-01T08:00:00.000Z'),
        deletedAt: null,
        confidential: false,
        projectId: 'proj-secret',
      },
    ];
    const secret = setup(secretProjectLetter, [], { 'proj-secret': 'secret' });
    expect(await secret.access.check('file-1', 'u1')).toEqual({
      canView: true,
      canEdit: false,
      immutable: true,
      textDenied: true,
    });

    const missingState = setup(secretProjectLetter, [], {});
    expect(await missingState.access.check('file-1', 'u1')).toEqual({
      canView: true,
      canEdit: false,
      immutable: true,
      textDenied: true,
    });

    const openProjectLetter: Row[] = [
      {
        registeredAt: new Date('2026-10-01T08:00:00.000Z'),
        deletedAt: null,
        confidential: false,
        projectId: 'proj-open',
      },
    ];
    const open = setup(openProjectLetter, [], { 'proj-open': 'open' });
    expect(await open.access.check('file-1', 'u1')).toEqual({
      canView: true,
      canEdit: false,
      immutable: true,
      textDenied: false,
    });
  });

  it('textDeniedFileIds выявляет confidential, deletedAt и письма секретного проекта (батч и фолбэк)', async () => {
    const rows = [
      { fileId: 'f-open', deletedAt: null, confidential: false, projectId: 'proj-open' },
      { fileId: 'f-conf', deletedAt: null, confidential: true, projectId: 'proj-open' },
      { fileId: 'f-deleted', deletedAt: new Date(), confidential: false, projectId: 'proj-open' },
      { fileId: 'f-secret', deletedAt: null, confidential: false, projectId: 'proj-secret' },
    ];
    const batchRepo = {
      visibilityByFile: vi.fn(),
      textPrivacyByFileIds: vi.fn(async () => rows),
    };
    const projects = {
      knowledgeStates: vi.fn(
        async () =>
          new Map([
            ['proj-open', { status: 'active', visibility: 'open' as const, name: 'Open' }],
            ['proj-secret', { status: 'active', visibility: 'secret' as const, name: 'Secret' }],
          ]),
      ),
    };
    const batchAccess = new LetterFileAccess(
      batchRepo as never,
      { effectivePermissions: vi.fn() } as never,
      undefined,
      projects as never,
    );

    expect(await batchAccess.textDeniedFileIds([])).toEqual(new Set());
    const denied = await batchAccess.textDeniedFileIds([
      'f-open',
      'f-conf',
      'f-deleted',
      'f-secret',
      'f-open',
    ]);
    expect(denied).toEqual(new Set(['f-conf', 'f-deleted', 'f-secret']));
    expect(batchRepo.textPrivacyByFileIds).toHaveBeenCalledWith(
      ['f-open', 'f-conf', 'f-deleted', 'f-secret'],
      undefined,
    );

    // Фолбэк без textPrivacyByFileIds через visibilityByFile
    const fallbackRepo = {
      visibilityByFile: vi.fn(async (id: string) =>
        id === 'f-secret'
          ? [{ deletedAt: null, confidential: false, projectId: 'proj-secret' }]
          : [{ deletedAt: null, confidential: false, projectId: 'proj-open' }],
      ),
    };
    const fallbackAccess = new LetterFileAccess(
      fallbackRepo as never,
      { effectivePermissions: vi.fn() } as never,
      undefined,
      projects as never,
    );
    expect(await fallbackAccess.textDeniedFileIds(['f-open', 'f-secret'])).toEqual(
      new Set(['f-secret']),
    );
  });

  it('скрывает вложение письма закрытого проекта от неучастника через hiddenProjectIds (#2038)', async () => {
    const repo = {
      visibilityByFile: vi.fn(async () => [
        {
          registeredAt: new Date('2026-10-01T08:00:00.000Z'),
          deletedAt: null,
          confidential: false,
          projectId: 'proj-secret',
          participants: [],
        },
      ]),
    };
    const membership = { effectivePermissions: vi.fn(async () => []) };
    const projects = {
      knowledgeStates: vi.fn(
        async () =>
          new Map([
            ['proj-secret', { status: 'active', visibility: 'secret' as const, name: 'S' }],
          ]),
      ),
      viewScopeFor: vi.fn(async () => ({
        visibleProjectIds: [],
        hiddenProjectIds: ['proj-secret'],
      })),
    };
    const access = new LetterFileAccess(
      repo as never,
      membership as never,
      undefined,
      projects as never,
    );
    expect(await access.check('file-1', 'outsider')).toEqual({
      canView: false,
      canEdit: false,
      deny: true,
      textDenied: true,
    });
  });
});
