import { CHAT_SYSTEM_AUTHOR_ID } from '@nodus/contracts';
import { describe, expect, it } from 'vitest';

import {
  detectEntityMentionQuery,
  detectMentionQuery,
  extractThreadMentionAuthors,
  mergeMentionCandidates,
} from './composer-mentions.js';

/** Логика @упоминаний композера (#176/#228): детектор запроса у каретки и
 *  слияние кандидатов; чипы/токены — composer-mention-registry (свои тесты). */

const UUID_A = '11111111-1111-4111-8111-111111111111';
const UUID_B = '22222222-2222-4222-8222-222222222222';

describe('detectMentionQuery', () => {
  it('@ у каретки — панель с пустым запросом', () => {
    expect(detectMentionQuery('привет @', 8)).toEqual({ query: '', start: 7, end: 8 });
  });

  it('@ + буквы — запрос до каретки', () => {
    expect(detectMentionQuery('привет @арт', 11)).toEqual({ query: 'арт', start: 7, end: 11 });
  });

  it('каретка ушла дальше запроса (пробел) — закрыто', () => {
    expect(detectMentionQuery('привет @арт ', 12)).toBeNull();
  });

  it('email a@b — не запрос: @ в середине слова', () => {
    expect(detectMentionQuery('пиши на a@b', 12)).toBeNull();
  });

  it('@ в начале строки — валидно', () => {
    expect(detectMentionQuery('@анн', 4)).toEqual({ query: 'анн', start: 0, end: 4 });
  });

  it('запрос длиннее 32 символов — закрыто', () => {
    expect(detectMentionQuery('@' + 'а'.repeat(33), 34)).toBeNull();
  });

  it('+ на границе слова открывает панель упоминаний (русская раскладка, #440)', () => {
    expect(detectMentionQuery('привет +', 8)).toEqual({ query: '', start: 7, end: 8 });
    expect(detectMentionQuery('привет +ива', 11)).toEqual({ query: 'ива', start: 7, end: 11 });
    expect(detectMentionQuery('+анн', 4)).toEqual({ query: 'анн', start: 0, end: 4 });
  });

  it('+ перед цифрами, в середине формулы или ++ не открывает панель (#440)', () => {
    expect(detectMentionQuery('+375291234567', 13)).toBeNull();
    expect(detectMentionQuery('плюс +10', 8)).toBeNull();
    expect(detectMentionQuery('итого 2+2', 9)).toBeNull();
    expect(detectMentionQuery('C++', 3)).toBeNull();
  });
});

describe('detectEntityMentionQuery (++/@@ #1395)', () => {
  it('срабатывает на ++ и @@ в начале строки и после пробела', () => {
    expect(detectEntityMentionQuery('++', 2)).toEqual({
      trigger: '++',
      query: '',
      start: 0,
      end: 2,
    });
    expect(detectEntityMentionQuery('см. @@ОВ1', 9)).toEqual({
      trigger: '@@',
      query: 'ОВ1',
      start: 4,
      end: 9,
    });
  });

  it('допускает один пробел внутри запроса и закрывается на втором пробеле или скобке', () => {
    expect(detectEntityMentionQuery('++раздел АР', 11)).toEqual({
      trigger: '++',
      query: 'раздел АР',
      start: 0,
      end: 11,
    });
    expect(detectEntityMentionQuery('++раздел АР 2', 13)).toBeNull();
    expect(detectEntityMentionQuery('++раздел  ', 10)).toBeNull();
    expect(detectEntityMentionQuery('++раздел(', 9)).toBeNull();
  });

  it('не конфликтует с ++подчёркиванием++, C++ и длинными строками', () => {
    expect(detectEntityMentionQuery('++важно++', 9)).toBeNull();
    expect(detectEntityMentionQuery('C++', 3)).toBeNull();
    expect(detectEntityMentionQuery('++' + 'а'.repeat(41), 43)).toBeNull();
  });
});

describe('mergeMentionCandidates', () => {
  const members = [{ id: UUID_A, displayName: 'Анна Первая', avatarUrl: null }];
  const directory = [
    {
      id: UUID_A,
      displayName: 'Анна Первая',
      status: 'active' as const,
      avatarUrl: null,
      positionName: 'ГИП',
      departmentName: 'Изыскания',
      email: 'anna@nodus.local',
      managerId: null,
      departmentId: null,
      positionId: null,
    },
    {
      id: UUID_B,
      displayName: 'Борис Второй',
      status: 'active' as const,
      avatarUrl: null,
      positionName: 'ГИП',
      departmentName: 'Изыскания',
      email: 'boris@nodus.local',
      managerId: null,
      departmentId: null,
      positionId: null,
    },
  ];

  it('«Все» первой строкой, затем участники и справочник; себя нет (#224)', () => {
    const list = mergeMentionCandidates(members, directory, '', undefined);
    expect(list[0]).toMatchObject({ id: 'all', isAll: true, inConversation: true });
    expect(list[1]).toMatchObject({
      id: UUID_A,
      inConversation: true,
      positionName: 'ГИП',
    });
    expect(list[2]).toMatchObject({ id: UUID_B, inConversation: false });
    // Себя не предлагаем (сервер пингует только ≠ автора): я = Анна.
    const asAnna = mergeMentionCandidates(members, directory, '', UUID_A);
    expect(asAnna.map((c) => c.id)).toEqual(['all', UUID_B]);
  });

  it('«Все» показывается по вводе «все», скрывается чужим запросом (#224)', () => {
    expect(mergeMentionCandidates([], [], 'вс', undefined)[0]?.id).toBe('all');
    expect(mergeMentionCandidates([], [], 'все', undefined)[0]?.id).toBe('all');
    expect(mergeMentionCandidates(members, [], 'б', undefined).some((c) => c.isAll)).toBe(false);
  });

  it('фильтр участников по подстроке без регистра', () => {
    const list = mergeMentionCandidates(members, [], 'АНН', undefined);
    expect(list.map((c) => c.id)).toEqual([UUID_A]);
  });

  it('поиск справочника по ФИО находит не-участника', () => {
    const list = mergeMentionCandidates([], directory, 'втор', undefined);
    expect(list.map((c) => c.id)).toEqual([UUID_B]);
    expect(list[0]?.inConversation).toBe(false);
  });

  it('автосмена раскладки находит @все, участников и сотрудников справочника (#1807)', () => {
    // 'dct' в QWERTY = 'все' в ЙЦУКЕН.
    expect(mergeMentionCandidates([], [], 'dct', undefined).map((c) => c.id)).toEqual(['all']);
    // 'fyy' в QWERTY = 'анн' в ЙЦУКЕН.
    expect(mergeMentionCandidates(members, [], 'fyy', undefined).map((c) => c.id)).toEqual([
      UUID_A,
    ]);
    // 'dnjh' в QWERTY = 'втор' в ЙЦУКЕН.
    expect(mergeMentionCandidates([], directory, 'dnjh', undefined).map((c) => c.id)).toEqual([
      UUID_B,
    ]);
    // 'фттф' в ЙЦУКЕН = 'anna' в QWERTY (поиск по email справочника).
    expect(mergeMentionCandidates([], directory, 'фттф', undefined).map((c) => c.id)).toEqual([
      UUID_A,
    ]);
    // Участник текущей беседы (есть одновременно в members и directory) также находится по email в обеих раскладках.
    expect(mergeMentionCandidates(members, directory, 'anna', undefined).map((c) => c.id)).toEqual([
      UUID_A,
    ]);
    expect(mergeMentionCandidates(members, directory, 'фттф', undefined).map((c) => c.id)).toEqual([
      UUID_A,
    ]);
  });

  it('в треде поднимает автора корня и свежих отвечающих выше остальных участников (#1753)', () => {
    const UUID_C = '33333333-3333-4333-8333-333333333333';
    const UUID_D = '44444444-4444-4444-8444-444444444444';
    const allMembers = [
      { id: UUID_D, displayName: 'Дмитрий Обычный', avatarUrl: null },
      { id: UUID_B, displayName: 'Борис Отвечавший', avatarUrl: null },
      { id: UUID_C, displayName: 'Виктор Свежий', avatarUrl: null },
      { id: UUID_A, displayName: 'Анна Автор', avatarUrl: null },
    ];
    const threadAuthors = [
      { id: UUID_A, displayName: 'Анна Автор', avatarUrl: null },
      { id: UUID_C, displayName: 'Виктор Свежий', avatarUrl: null },
      { id: UUID_B, displayName: 'Борис Отвечавший', avatarUrl: null },
    ];

    const list = mergeMentionCandidates(allMembers, [], '', undefined, {
      threadAuthors,
      membersSettled: true,
    });
    expect(list.map((c) => c.id)).toEqual(['all', UUID_A, UUID_C, UUID_B, UUID_D]);
    expect(list.every((c) => c.inConversation)).toBe(true);
  });

  it('пока страницы состава не догружены, автор треда идёт сверху без ложного «не в беседе» (#1753)', () => {
    const anna = { id: UUID_A, displayName: 'Анна Гребенщикова', avatarUrl: null };
    const loading = mergeMentionCandidates([], directory, 'гре', undefined, {
      threadAuthors: [anna],
      membersSettled: false,
    });
    expect(loading[0]).toMatchObject({
      id: UUID_A,
      inConversation: false,
      membershipPending: true,
    });

    // Справочник также не мигает ложным бейджем, пока состав ещё грузится.
    const loadingDir = mergeMentionCandidates([], directory, 'втор', undefined, {
      membersSettled: false,
    });
    expect(loadingDir[0]).toMatchObject({
      id: UUID_B,
      inConversation: false,
      membershipPending: true,
    });

    // После полной загрузки состава бывший участник честно получает «не в беседе» и не поднимается как член беседы.
    const settled = mergeMentionCandidates([], [directory[0]!], 'анн', undefined, {
      threadAuthors: [anna],
      membersSettled: true,
    });
    expect(settled[0]).toMatchObject({
      id: UUID_A,
      inConversation: false,
    });
    expect(settled[0]?.membershipPending).toBeUndefined();
  });

  it('memberProfiles сразу заполняет должности участников и авторов треда при пустом «@», не примешивая не-участников (#2085)', () => {
    const list = mergeMentionCandidates(members, [], '', undefined, {
      threadAuthors: [members[0]!],
      membersSettled: true,
      memberProfiles: directory,
    });
    // При пустом запросе — только «Все» и участник беседы (Борис вне беседы не добавлен),
    // но у участника сразу заполнены должность и подразделение из кэша справочника.
    expect(list.map((c) => c.id)).toEqual(['all', UUID_A]);
    expect(list[1]).toMatchObject({
      id: UUID_A,
      positionName: 'ГИП',
      departmentName: 'Изыскания',
      inConversation: true,
    });
  });
});

describe('extractThreadMentionAuthors (#1753)', () => {
  const mk = (
    id: string,
    authorId: string,
    displayName: string,
    overrides?: { kind?: 'text' | 'system'; deletedAt?: string | null },
  ) => ({
    id,
    author: { id: authorId, displayName, avatarUrl: null },
    kind: overrides?.kind ?? ('text' as const),
    deletedAt: overrides?.deletedAt ?? null,
  });

  it('ставит автора корня первым, затем уникальных живых авторов ответов (свежие выше)', () => {
    const UUID_C = '33333333-3333-4333-8333-333333333333';
    const items = [
      mk('root', UUID_A, 'Анна'),
      mk('r1', UUID_B, 'Борис'),
      mk('r2', UUID_A, 'Анна'),
      mk('r3', CHAT_SYSTEM_AUTHOR_ID, 'Система', { kind: 'system' }),
      mk('r4', UUID_C, 'Виктор', { deletedAt: '2026-12-22T10:00:00.000Z' }),
      mk('r5', UUID_C, 'Виктор'),
      mk('r6', UUID_B, 'Борис'),
    ];
    expect(extractThreadMentionAuthors(items, 'root').map((u) => u.id)).toEqual([
      UUID_A,
      UUID_B,
      UUID_C,
    ]);
  });

  it('возвращает пустой массив для пустого списка или удалённого корня без живых ответов', () => {
    expect(extractThreadMentionAuthors(undefined, 'root')).toEqual([]);
    expect(
      extractThreadMentionAuthors(
        [mk('root', UUID_A, 'Анна', { deletedAt: '2026-12-22T10:00:00Z' })],
        'root',
      ),
    ).toEqual([]);
  });
});
