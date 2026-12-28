import { describe, expect, it } from 'vitest';

import { stripHighlightedAuthorPrefix } from './search-hit.mapper.js';
import {
  buildPrefixTsQuery,
  clampSearchText,
  digitsOf,
  likePrefixPattern,
  sanitizeSearchText,
  snippetAround,
} from './search-text.js';

describe('текст поисковой проекции (#952)', () => {
  it('C0-символы вырезаются, перевод строки и табуляция остаются', () => {
    expect(sanitizeSearchText('a\u0001b\u0002c')).toBe('a b c');
    expect(sanitizeSearchText('a\nb\tc')).toBe('a\nb\tc');
    expect(sanitizeSearchText('a\u0000b')).toBe('a b');
  });

  it('длина ограничивается многоточием', () => {
    expect(clampSearchText('  abc  ', 10)).toBe('abc');
    expect(clampSearchText('abcdef', 4)).toBe('abc…');
  });

  it('префикс LIKE экранирует метасимволы', () => {
    expect(likePrefixPattern('50%')).toBe('50\\%%');
    expect(likePrefixPattern('a_b')).toBe('a\\_b%');
  });

  it('цифры номера задачи', () => {
    expect(digitsOf('ПП-123')).toBe('123');
    expect(digitsOf('пп 42')).toBe('42');
    expect(digitsOf('123')).toBe('123');
    expect(digitsOf('Вх-2026/431')).toBeNull();
    expect(digitsOf('труба')).toBeNull();
  });

  it('сниппет ставит маркеры вокруг слова запроса и учитывает ё ↔ е (#1964)', () => {
    const text = 'Длинное описание про закупку труб для объекта на севере города';
    expect(snippetAround(text, 'труб')).toContain('\u0001труб\u0002');
    expect(snippetAround('Уточнить смету у Семёнова', 'семенов')).toContain('\u0001Семёнов\u0002');
    expect(snippetAround('Уточнить смету у Семенова', 'семёнов')).toContain('\u0001Семенов\u0002');
  });

  it('опечатка — начало текста без маркеров', () => {
    const snippet = snippetAround('Поставка металлопроката на объект', 'миталлопрокат');
    expect(snippet).not.toContain('\u0001');
    expect(snippet.startsWith('Поставка')).toBe(true);
  });

  it('snippetAround не разрезает суррогатную пару UTF-16 на границах среза (#1269)', () => {
    const emoji = '🚀';
    const text = `${emoji.repeat(10)} смета ${emoji.repeat(10)}`;
    const snippet = snippetAround(text, 'смета', 5);
    expect(Buffer.from(snippet, 'utf8').toString('utf8')).toBe(snippet);
    expect(snippet).toContain('\u0001смета\u0002');
  });

  it('stripHighlightedAuthorPrefix снимает дубль имени автора даже при подсветке внутри имени (#1269)', () => {
    expect(stripHighlightedAuthorPrefix('Иванов Иван: Согласовали смету', 'Иванов Иван')).toBe(
      'Согласовали смету',
    );
    expect(
      stripHighlightedAuthorPrefix(
        '\u0001Иванов\u0002 Иван: \u0001Смета\u0002 готова',
        'Иванов Иван',
      ),
    ).toBe('\u0001Смета\u0002 готова');
    expect(stripHighlightedAuthorPrefix('Петров П.: Другой автор', 'Иванов Иван')).toBe(
      'Петров П.: Другой автор',
    );
    // Если подсветка открылась внутри имени и закрывается в теле — восстанавливает `\u0001` без висячего `\u0002`.
    expect(
      stripHighlightedAuthorPrefix('\u0001Иванов Иван: смета\u0002 готова', ' Иванов Иван '),
    ).toBe('\u0001смета\u0002 готова');
    expect(stripHighlightedAuthorPrefix('Без автора', null)).toBe('Без автора');
  });

  it('buildPrefixTsQuery поддерживает minPrefixLength=3, сохраняя 2-символьные токены в AND без :* (#1774)', () => {
    expect(buildPrefixTsQuery('Ша')).toBe('Ша:*');
    expect(buildPrefixTsQuery('Ша', 3)).toBeNull();
    expect(buildPrefixTsQuery('Шай', 3)).toBe('Шай:*');
    expect(buildPrefixTsQuery('АС КЖ', 3)).toBeNull();
    // Смешанные запросы сохраняют 2-символьные марки/шифры точными в AND, не теряя их в OR-ветке.
    expect(buildPrefixTsQuery('АС договор', 3)).toBe('АС & договор:*');
    expect(buildPrefixTsQuery('2053-АР', 3)).toBe('2053:* & АР');
    // Лимит > 4 токенов проверяется ДО фильтрации коротких токенов (не деградирует до одного слова).
    expect(buildPrefixTsQuery('05-26-37-48 договор', 3)).toBeNull();
  });
});
