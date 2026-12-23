import { describe, expect, it } from 'vitest';

import {
  buildPrefixTsQueryParts,
  extractDotTokenKeywords,
  parseCompoundToken,
} from './search-compound-tokens.js';
import { buildPrefixTsQuery } from './search-text.js';

describe('составные токены с точкой и @ в префиксном поиске (#1801)', () => {
  it('parseCompoundToken распознаёт логины, email, домены и версии и отвергает мусор/кириллицу', () => {
    expect(parseCompoundToken('a.pu')).toBe('a.pu');
    expect(parseCompoundToken('a.puz')).toBe('a.puz');
    expect(parseCompoundToken('A.Puzikov')).toBe('a.puzikov');
    expect(parseCompoundToken('a.puzikov@passatproekt.by')).toBe('a.puzikov@passatproekt.by');
    expect(parseCompoundToken('a.puzikov@passatproekt.b')).toBe('a.puzikov@passatproekt.b');
    expect(parseCompoundToken('a.puzikov@pass')).toBe('a.puzikov@pass');
    expect(parseCompoundToken('a.puzikov@')).toBe('a.puzikov@');
    expect(parseCompoundToken('a.b-c@passat-proekt.by')).toBe('a.b-c@passat-proekt.by');
    expect(parseCompoundToken('nodus.b')).toBe('nodus.b');
    expect(parseCompoundToken('nodus.by')).toBe('nodus.by');
    expect(parseCompoundToken('sub-domain.by')).toBe('sub-domain.by');
    expect(parseCompoundToken('test-1.by')).toBe('test-1.by');
    expect(parseCompoundToken('file_name.p')).toBe('file_name.p');
    expect(parseCompoundToken('1.2')).toBe('1.2');
    expect(parseCompoundToken('v1.2.3')).toBe('v1.2.3');
    expect(parseCompoundToken('a.puzikov.')).toBe('a.puzikov');
    expect(parseCompoundToken('a@b.c')).toBe('a@b.c');
    expect(parseCompoundToken('a@b')).toBe('a@b');

    // Мусорная пунктуация, кириллица и дефисы с числовым хвостом отклоняются.
    expect(parseCompoundToken('a.')).toBeNull();
    expect(parseCompoundToken('.')).toBeNull();
    expect(parseCompoundToken('..')).toBeNull();
    expect(parseCompoundToken('a..b')).toBeNull();
    expect(parseCompoundToken('.a.b')).toBeNull();
    expect(parseCompoundToken('a@')).toBeNull();
    expect(parseCompoundToken('@b')).toBeNull();
    expect(parseCompoundToken('a@@b')).toBeNull();
    expect(parseCompoundToken('a@b@c')).toBeNull();
    expect(parseCompoundToken('a.@b')).toBeNull();
    expect(parseCompoundToken('a@.b')).toBeNull();
    expect(parseCompoundToken('И.Иванов')).toBeNull();
    expect(parseCompoundToken('г.Минск')).toBeNull();
    expect(parseCompoundToken('1.03.01-2019')).toBeNull();
    expect(parseCompoundToken('doc-1.2')).toBeNull();
    expect(parseCompoundToken('foo.bar-baz')).toBeNull();
  });

  it('buildPrefixTsQueryParts и buildPrefixTsQuery сохраняют точку и @ без ложного матча pu:*', () => {
    expect(buildPrefixTsQueryParts('a.pu')).toEqual({ words: null, literals: "'a.pu':*" });
    expect(buildPrefixTsQuery('a.pu')).toBe("'a.pu':*");
    expect(buildPrefixTsQuery('a.puz')).toBe("'a.puz':*");
    expect(buildPrefixTsQuery('a.puzi')).toBe("'a.puzi':*");
    expect(buildPrefixTsQuery('a.puzikov')).toBe("'a.puzikov':*");
    expect(buildPrefixTsQuery('A.Puzikov@Pass')).toBe("'a.puzikov@pass':*");
    expect(buildPrefixTsQuery('a.puzikov@passatproekt.b')).toBe("'a.puzikov@passatproekt.b':*");
    expect(buildPrefixTsQuery('a.puzikov@')).toBe("'a.puzikov@':*");
    expect(buildPrefixTsQuery('nodus.b')).toBe("'nodus.b':*");
    expect(buildPrefixTsQuery('nodus.by')).toBe("'nodus.by':*");
    expect(buildPrefixTsQuery('1.2')).toBe("'1.2':*");
    expect(buildPrefixTsQuery('puzikov')).toBe('puzikov:*');
    expect(buildPrefixTsQuery('a@b.c')).toBe("'a@b.c':*");

    // Смешанные запросы разделяют обычные слова (стемминг) и составные литералы.
    expect(buildPrefixTsQueryParts('почта a.puz')).toEqual({
      words: 'почта:*',
      literals: "'a.puz':*",
    });
    expect(buildPrefixTsQuery('почта a.puz')).toBe("почта:* & 'a.puz':*");
    expect(buildPrefixTsQueryParts('СП 1.03.01-2019')).toEqual({
      words: 'СП:* & 2019:*',
      literals: "'1.03.01':*",
    });
    expect(buildPrefixTsQueryParts('doc-1.2')).toEqual({
      words: 'doc:*',
      literals: "'1.2':*",
    });
    expect(buildPrefixTsQueryParts('a.b-c')).toEqual({
      words: null,
      literals: "'a.b':*",
    });

    // Кириллица с точкой идёт в обычную ветку со стеммингом.
    expect(buildPrefixTsQueryParts('И.Иванов')).toEqual({
      words: 'Иванов:*',
      literals: null,
    });
  });

  it('безопасно обрабатывает мусорную пунктуацию и попытки инъекции операторов tsquery', () => {
    expect(buildPrefixTsQuery('a.')).toBeNull();
    expect(buildPrefixTsQuery('.')).toBeNull();
    expect(buildPrefixTsQuery('...')).toBeNull();
    expect(buildPrefixTsQuery('a..b')).toBeNull();
    expect(buildPrefixTsQuery('a@')).toBeNull();
    expect(buildPrefixTsQuery('a@@b')).toBeNull();
    expect(buildPrefixTsQuery("a.puzikov' | (1=1)")).toEqual("'a.puzikov':*");
    expect(buildPrefixTsQuery("a'b.c")).toBe("'b.c':*");
    expect(buildPrefixTsQuery('a\\b.c')).toBe("'b.c':*");
    expect(buildPrefixTsQuery('a.puz:!*&|()')).toBe("'a.puz':*");
  });

  it('сохраняет защиту коротких OCR-запросов при minPrefixLength=3 (#1774)', () => {
    expect(buildPrefixTsQuery('Ша', 3)).toBeNull();
    expect(buildPrefixTsQuery('АС КЖ', 3)).toBeNull();
    expect(buildPrefixTsQuery('Шай', 3)).toBe('Шай:*');
    expect(buildPrefixTsQuery('АС договор', 3)).toBe('АС & договор:*');
    expect(buildPrefixTsQuery('2053-АР', 3)).toBe('2053:* & АР');
    expect(buildPrefixTsQuery('05-26-37-48 договор', 3)).toBeNull();
    // Короткие 2-символьные по буквам/цифрам (`1.2`, `a.b`, `a@b`) не расширяются в OCR.
    expect(buildPrefixTsQuery('1.2', 3)).toBeNull();
    expect(buildPrefixTsQuery('a.b', 3)).toBeNull();
    expect(buildPrefixTsQuery('a@b', 3)).toBeNull();
    // Но при наличии длинного слова сохраняются точными литералами в AND.
    expect(buildPrefixTsQueryParts('a.b договор', 3)).toEqual({
      words: 'договор:*',
      literals: "'a.b'",
    });
    // `a.pu` (3 буквенных символа) и `a.puz` (4) проходят порог ≥ 3.
    expect(buildPrefixTsQueryParts('a.pu', 3)).toEqual({
      words: null,
      literals: "'a.pu':*",
    });
    expect(buildPrefixTsQueryParts('АС a.puz', 3)).toEqual({
      words: 'АС',
      literals: "'a.puz':*",
    });
  });

  it('extractDotTokenKeywords извлекает суффиксы логинов, email и поддоменов без мусора', () => {
    expect(extractDotTokenKeywords('Ваша почта: a.puzikov@passatproekt.by')).toBe(
      'puzikov passatproekt.by',
    );
    expect(extractDotTokenKeywords('если в поиске забить a.puzikov или nodus.by')).toBe('puzikov');
    expect(extractDotTokenKeywords('Контакт i.ivanov@mail.passatproekt.by')).toBe(
      'ivanov mail.passatproekt.by passatproekt.by',
    );
    expect(extractDotTokenKeywords('Открыть https://nodus.passatproekt.by/tasks/123')).toBe(
      'passatproekt.by',
    );
    expect(extractDotTokenKeywords('Портал sub.nodus.by и first.middle.puzikov')).toBe(
      'nodus.by middle.puzikov puzikov',
    );

    // TLD, расширения файлов, версии и обычный русский текст не засоряют keywords.
    expect(extractDotTokenKeywords('nodus.by example.com report.pdf contract.docx')).toBe('');
    expect(extractDotTokenKeywords('Версия v1.2.3 по ГОСТ 21.1101 и 50-23/37.1')).toBe('');
    expect(extractDotTokenKeywords('И.Иванов согласовал смету. Всё готово.')).toBe('');
    expect(extractDotTokenKeywords('Обычный текст без точек и адресов')).toBe('');

    // Учитывает существующие keywords и соблюдает лимиты на число/длину токенов.
    expect(extractDotTokenKeywords('a.puzikov@passatproekt.by', 'ПП-12 puzikov')).toBe(
      'passatproekt.by',
    );
    const manyLogins = Array.from({ length: 30 }, (_, i) => `a.userlogin${i}`).join(' ');
    const extracted = extractDotTokenKeywords(manyLogins);
    expect(extracted.split(' ').length).toBeLessThanOrEqual(16);
    expect(extracted.length).toBeLessThanOrEqual(200);
  });
});
