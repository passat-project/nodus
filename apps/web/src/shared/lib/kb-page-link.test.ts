import { describe, expect, it } from 'vitest';

import { normalizeKbHref, parseKbPageHref } from './kb-page-link.js';

const PAGE = '11111111-1111-4111-8111-111111111111';

describe('kb-page-link: общий разбор ссылок БЗ (#1543, #1561)', () => {
  it('нормализует легаси-пути страниц и пространств к /company/kb, прочие адреса не трогает', () => {
    expect(normalizeKbHref(`/kb/pages/${PAGE}`)).toBe(`/company/kb/pages/${PAGE}`);
    expect(normalizeKbHref(`/kb/pages/${PAGE.toUpperCase()}#Pravka-Vremeni`)).toBe(
      `/company/kb/pages/${PAGE}#pravka-vremeni`,
    );
    expect(normalizeKbHref(`/kb/spaces/${PAGE}`)).toBe(`/company/kb/spaces/${PAGE}`);
    expect(normalizeKbHref(`/company/kb/pages/${PAGE}`)).toBe(`/company/kb/pages/${PAGE}`);
    expect(normalizeKbHref('https://evil.example/kb/pages/' + PAGE)).toBe(
      `https://evil.example/kb/pages/${PAGE}`,
    );
  });

  it.each([
    [`/company/kb/pages/${PAGE}`, { pageId: PAGE }],
    [`/company/kb/pages/${PAGE}#pravka-vremeni`, { pageId: PAGE, headingSlug: 'pravka-vremeni' }],
    [`/kb/pages/${PAGE}`, { pageId: PAGE }],
    [`/kb/pages/${PAGE}#Pravka-Vremeni`, { pageId: PAGE, headingSlug: 'pravka-vremeni' }],
  ])('%s → %o', (href, expected) => {
    expect(parseKbPageHref(href)).toEqual(expected);
  });

  it.each([
    [`https://evil.example/company/kb/pages/${PAGE}`],
    [`/company/kb/spaces/${PAGE}`],
    [`/kb/spaces/${PAGE}`],
    ['/kb/pages/not-a-uuid'],
    [`/kb/pages/${PAGE}#../evil`],
    [`/kb/pages/${PAGE}/extra`],
    [''],
  ])('%s → null', (href) => {
    expect(parseKbPageHref(href)).toBeNull();
  });
});
