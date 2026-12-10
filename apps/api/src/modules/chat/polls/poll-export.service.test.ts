import { beforeEach, describe, expect, it, vi } from 'vitest';

const writer = vi.hoisted(() => ({
  sheets: [] as unknown[],
  options: undefined as
    | {
        features?: Array<{
          files?: {
            transform?: Record<
              string,
              {
                transform?: (
                  content: string,
                  options: unknown,
                  props: { sheetIndex: number },
                ) => string;
              }
            >;
          };
        }>;
      }
    | undefined,
}));

vi.mock('write-excel-file/node', () => ({
  default: (sheets: unknown[], options: unknown) => {
    writer.sheets = sheets;
    writer.options = options as typeof writer.options;
    return { toBuffer: async () => Buffer.from('PK') };
  },
}));

import { ErrorCode } from '@nodus/contracts';

import { DomainException } from '../../../core/errors/domain-exception.js';
import type { UserExportProfile } from '../../../core/ports/user-profile.port.js';
import type { MemberRow } from '../conversations/conversations.repository.js';
import { PollExportService } from './poll-export.service.js';
import type { PollSnapshot } from './poll.types.js';

const POLL_ID = '11111111-1111-4111-8111-111111111111';
const MESSAGE_ID = '22222222-2222-4222-8222-222222222222';
const CONVERSATION_ID = '33333333-3333-4333-8333-333333333333';
const AUTHOR = '44444444-4444-4444-8444-444444444444';
const USER_A = '55555555-5555-4555-8555-555555555555';
const USER_B = '66666666-6666-4666-8666-666666666666';
const OPTION_A = '77777777-7777-4777-8777-777777777777';
const OPTION_B = '88888888-8888-4888-8888-888888888888';

function member(userId: string, role: string): MemberRow {
  return {
    conversationId: CONVERSATION_ID,
    userId,
    role,
    lastReadSeq: 0n,
    lastReadAt: null,
    lastFeedReadSeq: 0n,
    lastFeedReadAt: null,
  } as MemberRow;
}

function snapshot(anonymous = false, conversationType = 'group'): PollSnapshot {
  return {
    row: {
      id: POLL_ID,
      messageId: MESSAGE_ID,
      question: 'Куда поедем?',
      multiple: false,
      anonymous,
      revote: true,
      allowAddOptions: true,
      closesAt: null,
      closedAt: null,
      createdBy: AUTHOR,
      authorId: AUTHOR,
      conversationType,
      conversationTitle: 'Проба',
      conversationId: CONVERSATION_ID,
      createdAt: new Date('2026-11-30T10:00:00Z'),
    },
    options: [
      { id: OPTION_A, pollId: POLL_ID, text: 'Минск', sortOrder: 0, createdById: null },
      { id: OPTION_B, pollId: POLL_ID, text: 'Гомель', sortOrder: 1, createdById: null },
    ],
    votes: [
      { pollId: POLL_ID, optionId: OPTION_A, userId: USER_A, createdAt: new Date() },
      { pollId: POLL_ID, optionId: OPTION_B, userId: USER_B, createdAt: new Date() },
    ],
  };
}

const profiles: UserExportProfile[] = [
  { id: AUTHOR, displayName: 'Анна Автор', departmentName: 'Проектный отдел', positionName: 'ГИП' },
  { id: USER_A, displayName: 'Борис Ночной', departmentName: 'Отдел', positionName: 'Инженер' },
  { id: USER_B, displayName: 'Вера Ночная', departmentName: 'Отдел', positionName: 'Сметчик' },
];

function service(options: {
  viewerId?: string;
  role?: string;
  anonymous?: boolean;
  conversationType?: string;
  members?: MemberRow[];
}) {
  const polls = {
    snapshotForMessage: vi.fn(async () => snapshot(options.anonymous, options.conversationType)),
    voters: vi.fn(async () => [
      { userId: USER_A, optionIds: [OPTION_A], votedAt: new Date('2026-11-30T11:00:00Z') },
      { userId: USER_B, optionIds: [OPTION_B], votedAt: new Date('2026-11-30T11:05:00Z') },
    ]),
  };
  const messages = { findByIdInConversation: vi.fn(async () => ({ deletedAt: null })) };
  const conversations = {
    findMembership: vi.fn(async () => member(options.viewerId ?? AUTHOR, options.role ?? 'owner')),
    listMembers: vi.fn(
      async () =>
        options.members ?? [
          member(AUTHOR, 'owner'),
          member(USER_A, 'member'),
          member(USER_B, 'member'),
        ],
    ),
  };
  const userProfiles = {
    findExportProfiles: vi.fn(async () => profiles),
    filterActiveUserIds: vi.fn(async (ids: string[]) => ids),
  };
  return {
    instance: new PollExportService(
      polls as never,
      messages as never,
      conversations as never,
      userProfiles as never,
    ),
    polls,
  };
}

beforeEach(() => {
  writer.sheets = [];
  writer.options = undefined;
});

describe('PollExportService (#1121)', () => {
  it('открытый опрос: три листа с именами и голосами', async () => {
    const { instance } = service({});
    const result = await instance.build(AUTHOR, CONVERSATION_ID, MESSAGE_ID);
    expect(result.buffer.toString()).toBe('PK');
    expect(result.fileName).toContain('Опрос');
    const sheets = writer.sheets as Array<{ sheet: string; data: unknown[][] }>;
    expect(sheets.map((sheet) => sheet.sheet)).toEqual(['Итоги', 'Голоса', 'Не голосовали']);
    const text = JSON.stringify(sheets);
    expect(text).toContain('Борис Ночной');
    expect(text).toContain('Минск');
    expect(text).toContain('Проголосовали');
  });

  it('анонимный опрос: только «Итоги», без имён и без автофильтров на отсутствующие листы', async () => {
    const { instance } = service({ anonymous: true });
    await instance.build(AUTHOR, CONVERSATION_ID, MESSAGE_ID);
    const sheets = writer.sheets as Array<{ sheet: string; data: unknown[][] }>;
    expect(sheets).toHaveLength(1);
    expect(sheets[0]?.sheet).toBe('Итоги');
    expect(JSON.stringify(sheets)).not.toContain('Борис Ночной');
    expect(JSON.stringify(sheets)).toContain('Анонимный');
    expect(writer.options?.features).toEqual([]);
  });

  it('фильтры: только таблицы с данными, без сводки, пустых строк и дублей definedNames', async () => {
    const { instance } = service({});
    await instance.build(AUTHOR, CONVERSATION_ID, MESSAGE_ID);
    const feature = writer.options?.features?.[0];
    const transform = feature?.files?.transform?.['xl/worksheets/sheet{id}.xml']?.transform;
    expect(transform).toBeTypeOf('function');
    const xml = '<worksheet><sheetData><row/></sheetData><mergeCells/></worksheet>';
    // Сводка — отчёт: автофильтра нет, даже если в ней есть таблица вариантов.
    expect(transform!(xml, {}, { sheetIndex: 0 })).toBe(xml);
    // Голоса: шапка + 2 строки.
    const votes = transform!(xml, {}, { sheetIndex: 1 });
    expect(votes).toContain('<autoFilter ref="A1:H3"/>');
    expect(votes.indexOf('<autoFilter')).toBeLessThan(votes.indexOf('<mergeCells'));
    // Не голосовали: шапка + 1 строка (автор).
    expect(transform!(xml, {}, { sheetIndex: 2 })).toContain('<autoFilter ref="A1:D2"/>');

    const workbook = feature?.files?.transform?.['xl/workbook.xml']?.transform;
    expect(workbook).toBeTypeOf('function');
    const defined = workbook!(
      '<workbook><sheets/><definedNames/><calcPr/></workbook>',
      [{}, {}, {}],
      { sheetIndex: 0 },
    );
    expect(defined.match(/<definedNames\b/g)).toHaveLength(1);
    expect(defined).toContain('_xlnm._FilterDatabase');
    expect(defined).toContain('&apos;Голоса&apos;!$A$1:$H$3');
  });

  it('оформление в тонах портала: индиго шапки, зелёная плашка вопроса', async () => {
    const { instance } = service({});
    await instance.build(AUTHOR, CONVERSATION_ID, MESSAGE_ID);
    const sheets = writer.sheets as Array<{ data: unknown[][] }>;
    const title = sheets[0]?.data[0]?.[0] as { textColor?: string };
    const question = sheets[0]?.data[1]?.[0] as { backgroundColor?: string };
    const header = sheets[0]?.data[10]?.[0] as { backgroundColor?: string };
    expect(title.textColor).toBe('#4B57C8');
    expect(question.backgroundColor).toBe('#A6C393');
    expect(header.backgroundColor).toBe('#4B57C8');
  });

  it('чужой участник не выгружает, админ — выгружает', async () => {
    const memberService = service({ viewerId: USER_A, role: 'member' });
    await expect(
      memberService.instance.build(USER_A, CONVERSATION_ID, MESSAGE_ID),
    ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });
    const adminService = service({ viewerId: USER_A, role: 'admin' });
    await expect(
      adminService.instance.build(USER_A, CONVERSATION_ID, MESSAGE_ID),
    ).resolves.toBeTruthy();
  });

  it('в личной переписке выгружает только автор', async () => {
    const { instance } = service({ viewerId: USER_A, role: 'owner', conversationType: 'direct' });
    await expect(instance.build(USER_A, CONVERSATION_ID, MESSAGE_ID)).rejects.toBeInstanceOf(
      DomainException,
    );
  });
});
