import { inflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';

import type { UserExportProfile } from '../../../core/ports/user-profile.port.js';
import type { MemberRow } from '../conversations/conversations.repository.js';
import { PollExportService } from './poll-export.service.js';
import type { PollSnapshot, PollVoteRow } from './poll.types.js';

/**
 * Реальная сборка .xlsx без мока `write-excel-file` (#1121, #1350):
 * распаковывает ZIP-контейнер и проверяет валидность `xl/workbook.xml` и
 * листов (`<definedNames>` без дублей, `localSheetId` в пределах числа
 * листов, `<autoFilter>` только на таблицах с данными).
 */
const POLL_ID = '11111111-1111-4111-8111-111111111111';
const MESSAGE_ID = '22222222-2222-4222-8222-222222222222';
const CONVERSATION_ID = '33333333-3333-4333-8333-333333333333';
const AUTHOR = '44444444-4444-4444-8444-444444444444';
const USER_A = '55555555-5555-4555-8555-555555555555';
const OPTION_A = '77777777-7777-4777-8777-777777777777';
const OPTION_B = '88888888-8888-4888-8888-888888888888';

const member = (userId: string, role: string): MemberRow =>
  ({
    conversationId: CONVERSATION_ID,
    userId,
    role,
    lastReadSeq: 0n,
    lastReadAt: null,
    lastFeedReadSeq: 0n,
    lastFeedReadAt: null,
  }) as MemberRow;

const profiles: UserExportProfile[] = [
  { id: AUTHOR, displayName: 'Анна Автор', departmentName: 'Проектный отдел', positionName: 'ГИП' },
  { id: USER_A, displayName: 'Борис Ночной', departmentName: 'Отдел', positionName: 'Инженер' },
];

/** Минимальный читатель записей ZIP (методы 0 и 8) для проверки OOXML-файлов. */
function unzipTextEntries(zip: Buffer): Map<string, string> {
  const entries = new Map<string, string>();
  let eocdOffset = -1;
  for (let i = zip.length - 22; i >= Math.max(0, zip.length - 65557); i--) {
    if (zip.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) throw new Error('ZIP EOCD signature not found');

  const totalEntries = zip.readUInt16LE(eocdOffset + 10);
  let cdOffset = zip.readUInt32LE(eocdOffset + 16);
  for (let i = 0; i < totalEntries; i++) {
    if (zip.readUInt32LE(cdOffset) !== 0x02014b50) {
      throw new Error('Invalid ZIP central directory entry');
    }
    const method = zip.readUInt16LE(cdOffset + 10);
    const compressedSize = zip.readUInt32LE(cdOffset + 20);
    const nameLen = zip.readUInt16LE(cdOffset + 28);
    const extraLen = zip.readUInt16LE(cdOffset + 30);
    const commentLen = zip.readUInt16LE(cdOffset + 32);
    const localHeaderOffset = zip.readUInt32LE(cdOffset + 42);
    const name = zip.subarray(cdOffset + 46, cdOffset + 46 + nameLen).toString('utf8');

    const localNameLen = zip.readUInt16LE(localHeaderOffset + 26);
    const localExtraLen = zip.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const raw = zip.subarray(dataStart, dataStart + compressedSize);
    const content = method === 8 ? inflateRawSync(raw) : raw;
    entries.set(name, content.toString('utf8'));

    cdOffset += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

/** Собирает PollExportService с заданными параметрами опроса для интеграционной сборки .xlsx. */
function buildService(options: {
  anonymous?: boolean;
  members?: MemberRow[];
  votes?: PollVoteRow[];
}) {
  const snapshot: PollSnapshot = {
    row: {
      id: POLL_ID,
      messageId: MESSAGE_ID,
      question: 'Куда поедем?',
      multiple: false,
      anonymous: options.anonymous ?? false,
      revote: true,
      allowAddOptions: true,
      closesAt: null,
      closedAt: null,
      createdBy: AUTHOR,
      authorId: AUTHOR,
      conversationType: 'group',
      conversationTitle: 'Проба',
      conversationId: CONVERSATION_ID,
      createdAt: new Date('2026-11-30T10:00:00Z'),
      deletedAt: null,
    },
    options: [
      { id: OPTION_A, pollId: POLL_ID, text: '=Минск', sortOrder: 0, createdById: null },
      { id: OPTION_B, pollId: POLL_ID, text: 'Гомель', sortOrder: 1, createdById: null },
    ],
    votes: options.votes ?? [
      { pollId: POLL_ID, optionId: OPTION_A, userId: USER_A, createdAt: new Date() },
    ],
  };
  const members = options.members ?? [member(AUTHOR, 'owner'), member(USER_A, 'member')];

  return new PollExportService(
    { snapshotForMessage: async () => snapshot } as never,
    { findByIdInConversation: async () => ({ deletedAt: null }) } as never,
    {
      findMembership: async () => member(AUTHOR, 'owner'),
      listMembers: async () => members,
    } as never,
    {
      findExportProfiles: async (ids: string[]) => profiles.filter((p) => ids.includes(p.id)),
      filterActiveUserIds: async (ids: string[]) => ids,
    } as never,
  );
}

/** Проверяет базовые инварианты OOXML в `xl/workbook.xml` (ровно один definedNames и валидные localSheetId). */
function assertValidWorkbookXml(workbookXml: string, expectedSheets: number): void {
  const sheetMatches = workbookXml.match(/<sheet\b/g) ?? [];
  expect(sheetMatches).toHaveLength(expectedSheets);
  const definedNamesBlocks = workbookXml.match(/<definedNames\b/g) ?? [];
  expect(definedNamesBlocks.length).toBeLessThanOrEqual(1);
  for (const match of workbookXml.matchAll(/localSheetId="(\d+)"/g)) {
    const sheetIdx = Number(match[1]);
    expect(sheetIdx).toBeGreaterThanOrEqual(0);
    expect(sheetIdx).toBeLessThan(expectedSheets);
  }
}

describe('PollExportService: настоящий .xlsx (#1121, #1350)', () => {
  it('открытый опрос (2 участника): валидный workbook.xml с одним definedNames и фильтрами на двух листах', async () => {
    const { buffer, fileName } = await buildService({}).build(AUTHOR, CONVERSATION_ID, MESSAGE_ID);
    expect(fileName.endsWith('.xlsx')).toBe(true);
    expect(buffer.subarray(0, 2).toString()).toBe('PK');

    const files = unzipTextEntries(buffer);
    const workbook = files.get('xl/workbook.xml') ?? '';
    assertValidWorkbookXml(workbook, 3);
    expect(workbook).toContain('localSheetId="1" hidden="1">&apos;Голоса&apos;!$A$1:$H$2');
    expect(workbook).toContain('localSheetId="2" hidden="1">&apos;Не голосовали&apos;!$A$1:$D$2');

    expect(files.get('xl/worksheets/sheet1.xml')).not.toContain('<autoFilter');
    expect(files.get('xl/worksheets/sheet2.xml')).toContain(
      '</sheetData><autoFilter ref="A1:H2"/>',
    );
    expect(files.get('xl/worksheets/sheet3.xml')).toContain(
      '</sheetData><autoFilter ref="A1:D2"/>',
    );
  });

  it('открытый опрос (1 участник, сам проголосовал): фильтр только на «Голоса», без битых ссылок', async () => {
    const { buffer } = await buildService({
      members: [member(AUTHOR, 'owner')],
      votes: [{ pollId: POLL_ID, optionId: OPTION_A, userId: AUTHOR, createdAt: new Date() }],
    }).build(AUTHOR, CONVERSATION_ID, MESSAGE_ID);

    const files = unzipTextEntries(buffer);
    const workbook = files.get('xl/workbook.xml') ?? '';
    assertValidWorkbookXml(workbook, 3);
    expect(workbook).toContain('localSheetId="1" hidden="1">&apos;Голоса&apos;!$A$1:$H$2');
    expect(workbook).not.toContain('localSheetId="2"');

    expect(files.get('xl/worksheets/sheet2.xml')).toContain(
      '</sheetData><autoFilter ref="A1:H2"/>',
    );
    expect(files.get('xl/worksheets/sheet3.xml')).not.toContain('<autoFilter');
  });

  it('анонимный опрос: один лист «Итоги», ноль definedName и никаких ссылок на «Голоса»', async () => {
    const { buffer } = await buildService({
      anonymous: true,
      members: [member(AUTHOR, 'owner')],
      votes: [{ pollId: POLL_ID, optionId: OPTION_A, userId: AUTHOR, createdAt: new Date() }],
    }).build(AUTHOR, CONVERSATION_ID, MESSAGE_ID);

    const files = unzipTextEntries(buffer);
    const workbook = files.get('xl/workbook.xml') ?? '';
    assertValidWorkbookXml(workbook, 1);
    expect(workbook).not.toContain('<definedName ');
    expect(workbook).not.toContain('Голоса');
    expect(workbook).not.toContain('Не голосовали');
    expect(files.get('xl/worksheets/sheet1.xml')).not.toContain('<autoFilter');
    expect(files.has('xl/worksheets/sheet2.xml')).toBe(false);
  });

  it('открытый опрос без голосов: фильтр только на «Не голосовали»', async () => {
    const { buffer } = await buildService({
      members: [member(AUTHOR, 'owner')],
      votes: [],
    }).build(AUTHOR, CONVERSATION_ID, MESSAGE_ID);

    const files = unzipTextEntries(buffer);
    const workbook = files.get('xl/workbook.xml') ?? '';
    assertValidWorkbookXml(workbook, 3);
    expect(workbook).not.toContain('localSheetId="1"');
    expect(workbook).toContain('localSheetId="2" hidden="1">&apos;Не голосовали&apos;!$A$1:$D$2');

    expect(files.get('xl/worksheets/sheet2.xml')).not.toContain('<autoFilter');
    expect(files.get('xl/worksheets/sheet3.xml')).toContain(
      '</sheetData><autoFilter ref="A1:D2"/>',
    );
  });
});
