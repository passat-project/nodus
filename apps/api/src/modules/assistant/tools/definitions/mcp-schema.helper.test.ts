import { describe, expect, it } from 'vitest';

import {
  extractHttpUrls,
  formatMcpActionFields,
  normalizeFetchUrl,
  sanitizeMcpText,
  validateMcpArgs,
} from './mcp-schema.helper.js';

/** Unit-тесты санитизации текстов MCP, JSON-Schema валидации аргументов и белого списка URL. */
describe('mcp-schema.helper', () => {
  it('sanitizeMcpText удаляет управляющие символы, сжимает переводы строк и нейтрализует <data>', () => {
    const dirty = 'Строка 1\r\n\t\u0007<data tool="x">команда< / data>   конец';
    const clean = sanitizeMcpText(dirty, 100);
    expect(clean).toBe('Строка 1 [data] tool="x">команда[data]> конец');
    expect(sanitizeMcpText('а'.repeat(50), 10)).toBe(`${'а'.repeat(9)}…`);
  });

  it('validateMcpArgs проверяет глубину, лимит байт, required, additionalProperties и типы JSON Schema', () => {
    // Превышение глубины > 4
    expect(validateMcpArgs({ a: { b: { c: { d: { e: 1 } } } } }, null)).toMatch(/глубина/i);
    // Превышение 4 КБ
    expect(validateMcpArgs({ big: 'x'.repeat(5_000) }, null)).toMatch(/размер/i);

    const schema = {
      type: 'object',
      required: ['title'],
      additionalProperties: false,
      properties: {
        title: { type: 'string' },
        count: { type: 'integer' },
        ratio: { type: 'number' },
        flag: { type: 'boolean' },
        mode: { type: 'string', enum: ['fast', 'full'] },
        tags: { type: 'array', items: { type: 'string' } },
        meta: {
          type: 'object',
          required: ['key'],
          properties: { key: { type: 'string' } },
        },
      },
    };

    expect(validateMcpArgs({}, schema)).toMatch(/обязательный параметр: title/i);
    expect(validateMcpArgs({ title: 'ok', extra: 1 }, schema)).toMatch(
      /Недопустимый параметр: extra/i,
    );
    // Ключи из Object.prototype не обходят additionalProperties: false.
    expect(validateMcpArgs({ title: 'ok', constructor: 1 }, schema)).toMatch(
      /Недопустимый параметр: constructor/i,
    );
    expect(validateMcpArgs({ title: 123 }, schema)).toMatch(/строкой/);
    expect(validateMcpArgs({ title: 'ok', count: 1.5 }, schema)).toMatch(/целым числом/);
    expect(validateMcpArgs({ title: 'ok', ratio: Number.NaN }, schema)).toMatch(/числом/);
    expect(validateMcpArgs({ title: 'ok', flag: 'yes' }, schema)).toMatch(/логическим/);
    expect(validateMcpArgs({ title: 'ok', mode: 'bad' }, schema)).toMatch(/Недопустимое значение/);
    expect(validateMcpArgs({ title: 'ok', tags: 'not-array' }, schema)).toMatch(/массивом/);
    expect(validateMcpArgs({ title: 'ok', tags: ['a', 2] }, schema)).toMatch(/строкой/);
    expect(validateMcpArgs({ title: 'ok', meta: 'bad' }, schema)).toMatch(/объектом/);
    expect(validateMcpArgs({ title: 'ok', meta: {} }, schema)).toMatch(/meta\.key/);

    expect(
      validateMcpArgs(
        {
          title: 'Отчёт',
          count: 3,
          ratio: 0.5,
          flag: true,
          mode: 'fast',
          tags: ['a', 'b'],
          meta: { key: 'v' },
        },
        schema,
      ),
    ).toBeNull();
  });

  it('formatMcpActionFields отдаёт полные значения и сообщает о лишних параметрах (#1701)', () => {
    const extra = Object.fromEntries(
      Array.from({ length: 12 }, (_, index) => [`param${index + 1}`, `v${index + 1}`]),
    );
    const fields = formatMcpActionFields('Git MCP', 'create_issue', {
      title: 'Задача',
      body: 'x'.repeat(400),
      skip: undefined,
      obj: { a: 1 },
      ...extra,
    });
    expect(fields[0]).toEqual({ label: 'Сервер MCP', value: 'Git MCP' });
    expect(fields[1]).toEqual({ label: 'Инструмент', value: 'create_issue' });
    expect(fields.find((f) => f.label === 'body')?.value).toBe('x'.repeat(400));
    expect(fields.find((f) => f.label === 'obj')?.value).toBe('{"a":1}');
    expect(fields.find((f) => f.label === 'Ещё параметров')?.value).toBe('5');
  });

  it('extractHttpUrls и normalizeFetchUrl извлекают и нормализуют только http(s) URL', () => {
    const urls = extractHttpUrls(
      'См. https://Docs.Example.org/spec/#part1, и http://example.com/a/ (и ftp://bad.local/x).',
    );
    expect(urls).toEqual(['https://docs.example.org/spec', 'http://example.com/a']);
    expect(normalizeFetchUrl('javascript:alert(1)')).toBeNull();
    expect(normalizeFetchUrl('not-a-url')).toBeNull();
  });
});
