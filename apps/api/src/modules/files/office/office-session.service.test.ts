import { describe, expect, it, vi } from 'vitest';
import type { AuthUser } from '@nodus/contracts';

import { SignedUrlService } from '../../../core/crypto/signed-url.service.js';
import type { FileAccessContributor } from '../../../core/ports/file-access.port.js';
import type { FileObjectRow, FileVersionRow } from '../files.repository.js';
import { FilesRepository } from '../files.repository.js';
import type { OfficeConfig } from './office.config.js';
import { OfficeSessionService } from './office-session.service.js';
import { OfficeTokenService } from './office-token.service.js';
import { DomainException } from '../../../core/errors/domain-exception.js';

const USER_ID = '00000000-0000-0000-0000-000000000001';
const OTHER_ID = '00000000-0000-0000-0000-000000000002';
const FILE_ID = '00000000-0000-0000-0000-00000000000f';

const SECRET = 'test-secret-32-chars-aaaaaaaaaaaa';

/** Создаёт тестового пользователя для сессий ONLYOFFICE. */
function makeUser(id: string): AuthUser {
  return { id, email: 'u@nodus.by', displayName: 'Тест Тестов', permissions: [] };
}

/** Создаёт мок-запись файла для OfficeSessionService. */
function makeFile(overrides: Partial<FileObjectRow> = {}): FileObjectRow {
  return {
    id: FILE_ID,
    ownerId: USER_ID,
    bucket: 'nodus-files',
    key: `files/${FILE_ID}`,
    blobId: null,
    version: 1,
    name: 'Смета.xlsx',
    mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    size: 1024,
    scanStatus: 'pending',
    derivedFrom: null,
    createdAt: new Date(),
    ...overrides,
  };
}

/** Создаёт конфигурацию ONLYOFFICE с настройками по умолчанию. */
function makeConfig(overrides: Partial<OfficeConfig> = {}): OfficeConfig {
  return {
    enabled: true,
    editEnabled: true,
    jwtSecret: SECRET,
    apiInternalUrl: 'http://api-internal:3001',
    internalUrl: 'http://ds-internal:80',
    maxViewBytes: 52_428_800,
    ...overrides,
  };
}

/** Собирает OfficeSessionService и его моки репозитория/реестра сессий. */
function makeService(
  file: FileObjectRow | null,
  configOverrides: Partial<OfficeConfig> = {},
  contributors: FileAccessContributor[] = [],
  versions: FileVersionRow[] = [],
) {
  const repo = {
    findById: vi.fn(async () => file),
    findVersions: vi.fn(async () => versions),
    findVersion: vi.fn(
      async (_id: string, v: number) => versions.find((r) => r.version === v) ?? null,
    ),
  } as unknown as FilesRepository;
  const config = makeConfig(configOverrides);
  const sessions = {
    register: vi.fn(async () => undefined),
    getActiveEditKey: vi.fn(async () => null),
    getOrCreateActiveEditKey: vi.fn(
      async (fileId: string, version: number) => `${fileId}.v${version}`,
    ),
  };
  const service = new OfficeSessionService(
    repo,
    config,
    new OfficeTokenService(config),
    new SignedUrlService({ STORAGE_URL_SECRET: SECRET }),
    { contributors: () => contributors } as never,
    sessions as never,
  );
  return { service, repo, sessions };
}

describe('OfficeSessionService (#138)', () => {
  it('владелец получает view-сессию: внутренние URL, JWT, документ-ключ с версией', async () => {
    const { service } = makeService(makeFile());
    const session = await service.createSession(FILE_ID, makeUser(USER_ID), 'view');
    expect(session.mode).toBe('view');
    expect(session.canEdit).toBe(true);
    expect(session.documentType).toBe('cell');
    expect(session.document.key).toBe(`${FILE_ID}.v1`);
    expect(session.document.url).toMatch(
      new RegExp(`^http://api-internal:3001/api/v1/files/${FILE_ID}/content\\?v=1&exp=`),
    );
    expect(session.editorConfig.callbackUrl).toBe(
      `http://api-internal:3001/api/v1/files/${FILE_ID}/office-callback`,
    );
    expect(session.editorConfig.lang).toBe('ru');
    expect(typeof session.token).toBe('string');
  });

  it('текстовый файл получает office=1 в подписи ссылки (#1007)', async () => {
    const { service } = makeService(makeFile({ name: 'Смета.txt', mime: 'text/plain' }));
    const session = await service.createSession(FILE_ID, makeUser(USER_ID), 'view');
    const url = new URL(session.document.url);
    expect(url.searchParams.get('office')).toBe('1');
    const exp = Number(url.searchParams.get('exp'));
    const sig = url.searchParams.get('sig') ?? '';
    const signedUrls = new SignedUrlService({ STORAGE_URL_SECRET: SECRET });
    // Версия и флаг входят в подпись: URL валиден именно как ресурс `id:v1:office` (SEC-03/SEC-07).
    expect(url.searchParams.get('v')).toBe('1');
    expect(signedUrls.verify(`${FILE_ID}:v1:office`, exp, sig)).toBe(true);
    expect(signedUrls.verify(`${FILE_ID}:office`, exp, sig)).toBe(false);
    expect(signedUrls.verify(FILE_ID, exp, sig)).toBe(false);
  });

  it('право контекста: контрибьютор chat открывает файл участнику беседы', async () => {
    const contributor: FileAccessContributor = {
      fileAccessContext: 'chat',
      check: vi.fn(async () => ({ canView: true, canEdit: true })),
    };
    const { service } = makeService(makeFile(), {}, [contributor]);
    const session = await service.createSession(FILE_ID, makeUser(OTHER_ID), 'view');
    expect(session.mode).toBe('view');
    expect(contributor.check).toHaveBeenCalledWith(FILE_ID, OTHER_ID);
  });

  it('чужой файл без контекста — NOT_FOUND (не раскрываем существование)', async () => {
    const { service } = makeService(makeFile());
    await expect(service.createSession(FILE_ID, makeUser(OTHER_ID), 'view')).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });

  it('контрибьютор с явным отказом не открывает доступ', async () => {
    const contributor: FileAccessContributor = {
      fileAccessContext: 'chat',
      check: vi.fn(async () => ({ canView: false, canEdit: false })),
    };
    const { service } = makeService(makeFile(), {}, [contributor]);
    await expect(service.createSession(FILE_ID, makeUser(OTHER_ID), 'view')).rejects.toBeInstanceOf(
      DomainException,
    );
  });

  it('явное вето контекста закрывает файл ДАЖЕ владельцу (конфиденциальное письмо, #461)', async () => {
    // Владение файлом не обходит круг участников: канцелярия загрузила скан,
    // письмо зарегистрировали конфиденциальным без неё — сессия офиса и
    // версии закрыты (иначе ownerId = обход видимости).
    const contributor: FileAccessContributor = {
      fileAccessContext: 'letter',
      check: vi.fn(async () => ({ canView: false, canEdit: false, deny: true })),
    };
    const { service } = makeService(makeFile(), {}, [contributor]);
    await expect(service.createSession(FILE_ID, makeUser(USER_ID), 'view')).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    await expect(service.listVersions(FILE_ID, USER_ID)).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });

  it('явное вето одного контекста не отменяет положительное решение другого (решающий задачи, #433)', async () => {
    // AUD-004: ChatFileAccess даёт deny не-участнику беседы, но решающий
    // задачи (#433) получает просмотр от второго контекста того же файла —
    // владение и вето одного контекста не должны гасить законный доступ.
    const chatDeny: FileAccessContributor = {
      fileAccessContext: 'chat',
      check: vi.fn(async () => ({ canView: false, canEdit: false, deny: true })),
    };
    const taskDecider: FileAccessContributor = {
      fileAccessContext: 'chat',
      check: vi.fn(async () => ({ canView: true, canEdit: false })),
    };
    const { service } = makeService(makeFile(), {}, [chatDeny, taskDecider]);
    const session = await service.createSession(FILE_ID, makeUser(OTHER_ID), 'edit');
    expect(session.mode).toBe('view');
    expect(session.canEdit).toBe(false);
  });

  it('регистрируются и edit-, и view-сессии с режимом и fileId для отзыва прав (#356, #1709)', async () => {
    const { service, sessions } = makeService(makeFile());

    const edit = await service.createSession(FILE_ID, makeUser(USER_ID), 'edit');
    expect(edit.mode).toBe('edit');
    expect(sessions.register).toHaveBeenCalledWith(USER_ID, `${FILE_ID}.v1`, 'edit', FILE_ID);

    sessions.register.mockClear();
    const view = await service.createSession(FILE_ID, makeUser(USER_ID), 'view');
    expect(view.mode).toBe('view');
    expect(sessions.register).toHaveBeenCalledWith(USER_ID, `${FILE_ID}.v1`, 'view', FILE_ID);
  });

  it('edit без права контекста деградирует в view (не 403)', async () => {
    const contributor: FileAccessContributor = {
      fileAccessContext: 'chat',
      check: vi.fn(async () => ({ canView: true, canEdit: false })),
    };
    const { service } = makeService(makeFile(), {}, [contributor]);
    const session = await service.createSession(FILE_ID, makeUser(OTHER_ID), 'edit');
    expect(session.mode).toBe('view');
    expect(session.canEdit).toBe(false);
    expect(session.document.permissions.edit).toBe(false);
  });

  it('edit при выключенном флаге правки деградирует в view', async () => {
    const { service } = makeService(makeFile(), { editEnabled: false });
    const session = await service.createSession(FILE_ID, makeUser(USER_ID), 'edit');
    expect(session.mode).toBe('view');
    expect(session.canEdit).toBe(false);
    expect(session.editorConfig.customization.forcesave).toBe(false);
  });

  it('view-only формат (epub) не даёт canEdit даже владельцу', async () => {
    const { service } = makeService(makeFile({ name: 'Книга.epub' }));
    const session = await service.createSession(FILE_ID, makeUser(USER_ID), 'edit');
    expect(session.mode).toBe('view');
    expect(session.canEdit).toBe(false);
    expect(session.documentType).toBe('word');
  });

  it('движок выключен — FILE_OFFICE_DISABLED 503', async () => {
    const { service } = makeService(makeFile(), { enabled: false });
    await expect(service.createSession(FILE_ID, makeUser(USER_ID), 'view')).rejects.toMatchObject({
      code: 'FILE_OFFICE_DISABLED',
    });
  });

  it('неофисный формат — FILE_OFFICE_UNSUPPORTED', async () => {
    const { service } = makeService(makeFile({ name: 'архив.zip' }));
    await expect(service.createSession(FILE_ID, makeUser(USER_ID), 'view')).rejects.toMatchObject({
      code: 'FILE_OFFICE_UNSUPPORTED',
    });
  });

  it('больше потолка — FILE_OFFICE_TOO_LARGE', async () => {
    const { service } = makeService(makeFile({ size: 60 * 1024 * 1024 }));
    await expect(service.createSession(FILE_ID, makeUser(USER_ID), 'view')).rejects.toMatchObject({
      code: 'FILE_OFFICE_TOO_LARGE',
    });
  });

  it('карантин — FILE_QUARANTINED 410', async () => {
    const { service } = makeService(makeFile({ scanStatus: 'infected' }));
    await expect(service.createSession(FILE_ID, makeUser(USER_ID), 'view')).rejects.toMatchObject({
      code: 'FILE_QUARANTINED',
    });
  });

  it('версия файла входит в ключ документа (кэш DS не смешивает версии)', async () => {
    const { service } = makeService(makeFile({ version: 3 }));
    const session = await service.createSession(FILE_ID, makeUser(USER_ID), 'view');
    expect(session.document.key).toBe(`${FILE_ID}.v3`);
  });

  it('запрос архивной версии всегда открывается в view (canEdit=false, свой ключ, регистрирует view-сессию, #495)', async () => {
    const v1: FileVersionRow = {
      id: '00000000-0000-0000-0000-0000000000v1',
      fileObjectId: FILE_ID,
      version: 1,
      key: `files/${FILE_ID}/v1`,
      blobId: null,
      size: 512,
      mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      sourceKey: null,
      sourceLastsave: null,
      createdAt: new Date('2026-12-01T10:00:00Z'),
    };
    const { service, sessions } = makeService(makeFile({ version: 3, size: 2048 }), {}, [], [v1]);
    const session = await service.createSession(FILE_ID, makeUser(USER_ID), 'edit', 1);
    expect(session).toMatchObject({ version: 1, size: 512, mode: 'view', canEdit: false });
    expect(session.document.key).toBe(`${FILE_ID}.v1.ro`);
    expect(session.document.url).toContain(`?v=1&`);
    expect(sessions.register).toHaveBeenCalledWith(USER_ID, `${FILE_ID}.v1.ro`, 'view', FILE_ID);
    await expect(
      service.createSession(FILE_ID, makeUser(USER_ID), 'view', 99),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('listVersions: подписанный URL на каждую версию; чужой — NOT_FOUND', async () => {
    const mime = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    const versions: FileVersionRow[] = [2, 1].map((version) => ({
      id: `00000000-0000-0000-0000-00000000000${version}`,
      fileObjectId: FILE_ID,
      version,
      key: `files/${FILE_ID}/v${version}`,
      blobId: null,
      size: version * 1024,
      mime,
      sourceKey: version === 1 ? null : `${FILE_ID}.v1`,
      sourceLastsave: null,
      createdAt: new Date(`2026-09-28T2${version}:00:00.000Z`),
    }));
    const { service } = makeService(makeFile({ version: 2 }), {}, [], versions);
    const list = await service.listVersions(FILE_ID, USER_ID);
    expect(list.items).toHaveLength(2);
    expect(list.items[0]).toMatchObject({ version: 2, size: 2048 });
    expect(list.items[0]!.url).toMatch(new RegExp(`/api/v1/files/${FILE_ID}/content\\?v=2&exp=`));
    expect(list.items[1]!.url).toMatch(new RegExp(`\\?v=1&exp=`));
    await expect(service.listVersions(FILE_ID, OTHER_ID)).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });

  it('прокидывает uiTheme в customization и JWT при переданной теме портала', async () => {
    const { service } = makeService(makeFile());
    const owner = makeUser(USER_ID);
    const darkSession = await service.createSession(FILE_ID, owner, 'view', undefined, 'dark');
    expect(darkSession.editorConfig.customization.uiTheme).toBe('theme-night');

    const lightSession = await service.createSession(FILE_ID, owner, 'view', undefined, 'light');
    expect(lightSession.editorConfig.customization.uiTheme).toBe('theme-white');

    const defaultSession = await service.createSession(FILE_ID, owner, 'view');
    expect(defaultSession.editorConfig.customization.uiTheme).toBeUndefined();
  });
});
