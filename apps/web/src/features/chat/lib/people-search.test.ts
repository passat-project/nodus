import { describe, expect, it } from 'vitest';
import type { UserListItem } from '@nodus/contracts';

import { filterPeopleForChat } from './people-search.js';

function person(id: string, displayName: string, extra: Partial<UserListItem> = {}): UserListItem {
  return {
    id,
    displayName,
    avatarUrl: null,
    status: 'active',
    departmentName: null,
    positionName: null,
    ...extra,
  } as UserListItem;
}

describe('filterPeopleForChat (#1589)', () => {
  const users = [
    person('me', 'Я Сам'),
    person('u-1', 'Гринюк (Ермакович) Анна Сергеевна', {
      positionName: 'Ведущий инженер',
      departmentName: 'Отдел ГИП',
    }),
    person('u-2', 'Буркунцова Сузанна', {
      positionName: 'Архитектор',
      departmentName: 'Мастерская №2',
    }),
    person('u-4', 'Анна Ночная'),
    person('u-3', 'Уволенный Сотрудник', { status: 'deactivated' }),
  ];

  it('при пустом запросе возвращает весь активный штат по алфавиту без себя и неактивных', () => {
    const result = filterPeopleForChat(users, {
      query: '',
      meId: 'me',
    });
    expect(result.map((u) => u.id)).toEqual(['u-4', 'u-2', 'u-1']);
  });

  it('ставит совпадения с начала слова (Анны) выше вхождения внутри слова (Сузанна) и не вырезает никого', () => {
    expect(filterPeopleForChat(users, { query: 'анна', meId: 'me' }).map((u) => u.id)).toEqual([
      'u-4',
      'u-1',
      'u-2',
    ]);

    expect(filterPeopleForChat(users, { query: 'ермакович', meId: 'me' }).map((u) => u.id)).toEqual(
      ['u-1'],
    );

    expect(
      filterPeopleForChat(users, {
        query: 'архитектор мастерская',
        meId: 'me',
      }).map((u) => u.id),
    ).toEqual(['u-2']);
  });

  it('при пустой прямой выдаче выполняет fallback по раскладке с сохранением ранжирования', () => {
    // «fyyf» → «анна»
    expect(filterPeopleForChat(users, { query: 'fyyf', meId: 'me' }).map((u) => u.id)).toEqual([
      'u-4',
      'u-1',
      'u-2',
    ]);

    // «thvf» → «ерма»
    expect(filterPeopleForChat(users, { query: 'thvf', meId: 'me' }).map((u) => u.id)).toEqual([
      'u-1',
    ]);
  });
});
