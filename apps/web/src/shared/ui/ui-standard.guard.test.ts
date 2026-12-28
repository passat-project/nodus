// @vitest-environment node
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

/**
 * Автоматические стражи UI-стандарта #1195: валидные токены темы,
 * плейсхолдеры без троеточий, чётная пиксельная сетка и ширины пикеров.
 * Любой новый агент получает красный тест вместо повторного визуального бага.
 */

const ROOT = fileURLToPath(new URL('../../../../../', import.meta.url));

function walk(dir: string, predicate: (path: string) => boolean): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    const stat = statSync(path);
    if (stat.isDirectory()) {
      if (entry === 'node_modules' || entry === 'dist' || entry === 'coverage') continue;
      out.push(...walk(path, predicate));
    } else if (predicate(path)) {
      out.push(path);
    }
  }
  return out;
}

describe('UI-стандарт #1195 — автостражи', () => {
  // Сканы деревьев apps/web/src и packages/ui/src — законно долгие тесты:
  // под нагрузкой полного прогона выходят за дефолтные 5 с (#1512).
  it('токены цвета: semantic-классы объявлены в @theme globals.css', { timeout: 30_000 }, () => {
    const css = readFileSync(join(ROOT, 'packages/ui/src/styles/globals.css'), 'utf8');
    const declared = themeColorTokens(css);
    const files = [
      ...walk(
        join(ROOT, 'apps/web/src'),
        (path) => /\.(ts|tsx)$/.test(path) && !/\.test\.(ts|tsx)$/.test(path),
      ),
      ...walk(
        join(ROOT, 'packages/ui/src'),
        (path) => /\.(ts|tsx)$/.test(path) && !/\.test\.(ts|tsx)$/.test(path),
      ),
    ];
    const bad: string[] = [];
    for (const file of files) {
      // Комментарии не считаем: `fill-bubble-*` в пояснении — не класс.
      for (const token of semanticClasses(readFileSync(file, 'utf8'))) {
        const name = token.replace(/^(bg|text|border|ring|fill|stroke)-/, '');
        if (!declared.has(name)) bad.push(`${relative(ROOT, file)}: ${token}`);
      }
    }
    expect([...new Set(bad)].sort()).toEqual([]);
  });

  it('страж токенов не принимает путь модуля за класс', () => {
    expect(semanticClasses("import { X } from './rich-text-bubble-menu.js';")).toEqual([]);
    expect(semanticClasses('<div className="text-danger-foreground" />')).toEqual([
      'text-danger-foreground',
    ]);
  });

  it('страж токенов читает только @theme, а не :root', () => {
    const fixture = [
      ':root { --danger-foreground: #fff; }',
      '@theme inline {',
      '  --color-primary: #000;',
      '}',
    ].join('\n');
    const tokens = themeColorTokens(fixture);
    expect(tokens.has('primary')).toBe(true);
    expect(tokens.has('danger-foreground')).toBe(false);
  });

  it('плейсхолдеры: нет троеточий в *Placeholder и search* (примеры URL допускаются)', () => {
    const files = walk(
      join(ROOT, 'packages/contracts/src/i18n'),
      (path) => /ru.*\.ts$/.test(path) && !/\.test\.ts$/.test(path),
    );
    const bad: string[] = [];
    for (const file of files) {
      for (const line of placeholderOffenders(readFileSync(file, 'utf8'))) {
        bad.push(`${relative(ROOT, file)}:${line}`);
      }
    }
    expect(bad).toEqual([]);
  });

  it('страж плейсхолдеров ловит search* и не трогает процессные статусы', () => {
    const source = [
      "searchPlaceholder: 'Поиск…',",
      "searchTypes: 'Типы…',",
      "searchLoading: 'Идёт поиск…',",
      "searchSearching: 'Ищем…',",
      "title: 'Заголовок…',",
      "searchHint: 'Поиск без троеточия',",
    ].join('\n');
    expect(placeholderOffenders(source)).toEqual([1, 2]);
  });

  it('пиксельная сетка @nodus/ui: нет нечётных size-7/size-9/size-3.5', () => {
    const files = walk(join(ROOT, 'packages/ui/src/components'), (path) => /\.tsx$/.test(path));
    const forbidden = /\b(?:size|h|w)-(?:2\.5|3\.5|5|7|9)\b/g;
    const bad: string[] = [];
    for (const file of files) {
      const source = readFileSync(file, 'utf8');
      for (const match of source.matchAll(forbidden))
        bad.push(`${relative(ROOT, file)}: ${match[0]}`);
    }
    expect(bad).toEqual([]);
  });

  it(
    'ширины пикеров: нет ручных w-72/w-80/w-[26rem] у оболочки и комбобоксов',
    { timeout: 30_000 },
    () => {
      const files = walk(
        join(ROOT, 'apps/web/src'),
        (path) => /\.tsx$/.test(path) && !/\.test\.tsx$/.test(path),
      ).filter((file) => {
        const source = readFileSync(file, 'utf8');
        const name = file.replace(/\\/g, '/').split('/').pop() ?? '';
        return (
          source.includes('EntityPickerPopover') || /-(?:picker|combobox|editor)\.tsx$/.test(name)
        );
      });
      const bad: string[] = [];
      for (const file of files) {
        for (const flagged of manualPickerWidths(readFileSync(file, 'utf8'))) {
          bad.push(`${relative(ROOT, file)}: ${flagged}`);
        }
      }
      expect(bad).toEqual([]);
    },
  );

  it('страж ширин пикеров ловит ручную ширину в многострочном открывающем теге', () => {
    // Красная фикстура: без неё страж мог бы снова проверять одну строку.
    expect(manualPickerWidths('<PopoverContent align="start" className="w-72 p-2">')).toEqual([
      'w-72',
    ]);
    expect(
      manualPickerWidths('<PopoverContent\n  align="start"\n  className="w-[26rem] p-2"\n>'),
    ).toEqual(['w-[26rem]']);
    // `=>` в обработчике не должен обрывать тег до className.
    expect(
      manualPickerWidths(
        '<PopoverContent\n  // комментарий с guard\'а\n  onOpenAutoFocus={(event) => {\n    event.preventDefault();\n  }}\n  className="w-72 p-2"\n>',
      ),
    ).toEqual(['w-72']);
    // Зелёная: канонические 22rem и ширина по триггеру допустимы, max-w — не ширина.
    expect(
      manualPickerWidths(
        '<PopoverContent className="w-[22rem] max-w-[26rem] w-(--radix-popover-trigger-width)">',
      ),
    ).toEqual([]);
  });

  it(
    'вертикальная обрезка текста (#1978): optical-center запрещён рядом с truncate на одном элементе',
    { timeout: 30_000 },
    () => {
      const files = [
        ...walk(
          join(ROOT, 'apps/web/src'),
          (path) => /\.tsx$/.test(path) && !/\.test\.tsx$/.test(path),
        ),
        ...walk(
          join(ROOT, 'packages/ui/src'),
          (path) => /\.tsx$/.test(path) && !/\.test\.tsx$/.test(path),
        ),
      ];
      const bad: string[] = [];
      for (const file of files) {
        for (const line of opticalCenterTruncateOffenders(readFileSync(file, 'utf8'))) {
          bad.push(`${relative(ROOT, file)}:${line}`);
        }
      }
      expect(bad).toEqual([]);
    },
  );

  it('страж optical-center + truncate ловит однострочные и многострочные className', () => {
    expect(
      opticalCenterTruncateOffenders('<span className="min-w-0 truncate optical-center">x</span>'),
    ).toEqual([1]);
    expect(
      opticalCenterTruncateOffenders(
        "<span\n  className={cn(\n    // комментарий с guard'ом\n    'min-w-0 truncate',\n    'optical-center',\n  )}\n>x</span>",
      ),
    ).toEqual([2]);
    expect(
      opticalCenterTruncateOffenders(
        '<span className="optical-center">1</span><span className="truncate">Длинный текст</span>',
      ),
    ).toEqual([]);
  });
});

/** Открывающие теги `<PopoverContent>`: фигурные скобки, строки и JSX-комментарии
 *  не обрывают тег на `>` из `=>` или сравнения. */
function popoverContentTags(source: string): string[] {
  const tags: string[] = [];
  for (const match of source.matchAll(/<PopoverContent\b/g)) {
    let depth = 0;
    let quote: string | null = null;
    let end = source.length;
    for (let index = match.index; index < source.length; index += 1) {
      const char = source[index];
      const next = source[index + 1];
      if (quote) {
        if (char === '\\') index += 1;
        else if (char === quote) quote = null;
        continue;
      }
      if (char === '/' && next === '/') {
        const lineEnd = source.indexOf('\n', index);
        index = lineEnd === -1 ? source.length : lineEnd;
        continue;
      }
      if (char === '/' && next === '*') {
        const commentEnd = source.indexOf('*/', index + 2);
        index = commentEnd === -1 ? source.length : commentEnd + 1;
        continue;
      }
      if (char === '"' || char === "'" || char === '`') {
        quote = char;
        continue;
      }
      if (char === '{') depth += 1;
      else if (char === '}') depth -= 1;
      else if (char === '>' && depth === 0) {
        end = index + 1;
        break;
      }
    }
    tags.push(source.slice(match.index, end));
  }
  return tags;
}

/** Ручные фиксированные ширины в открывающем теге `<PopoverContent>`. */
function manualPickerWidths(source: string): string[] {
  const forbidden = /(?<![-\w])w-\[(?!22rem)[0-9.]+rem\]|(?<![-\w])w-(?:56|64|72|80)\b/g;
  const bad: string[] = [];
  for (const tag of popoverContentTags(source)) {
    if (tag.includes('picker-width-ok')) continue;
    for (const match of tag.matchAll(forbidden)) bad.push(match[0]);
  }
  return bad;
}

/** Semantic-классы цвета; хвост пути модуля (`rich-text-bubble-menu`) классом
 *  не считается — перед классом не должно быть `-` или буквы. */
function semanticClasses(source: string): string[] {
  const semantic =
    /(?<![-\w])(?:bg|text|border|ring|fill|stroke)-(danger|success|warning|info|primary|secondary|muted|accent|destructive|card|popover|background|foreground|border|input|ring|sidebar|chat|bubble|tone|file)(?:-[a-z0-9]+)*/g;
  return [...source.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(semantic)].map((match) => match[0]);
}

/** Цветовые токены, объявленные именно в `@theme` (Tailwind v4 генерирует
 *  утилиты только из них, а не из `:root`/`[data-theme]`). */
function themeColorTokens(css: string): Set<string> {
  const declared = new Set<string>();
  for (const block of css.matchAll(/@theme(?:\s+inline)?\s*\{([\s\S]*?)\n\}/g)) {
    const body = block[1];
    if (!body) continue;
    for (const token of body.matchAll(/--color-([a-z0-9-]+)\s*:/g)) {
      const name = token[1];
      if (name) declared.add(name);
    }
  }
  return declared;
}

/** Номера строк, где в одном JSX-атрибуте `className` совмещены `optical-center`
 *  (`text-box-trim: trim-both; cap alphabetic`) и `truncate` (`overflow: hidden`):
 *  браузер физически срезает нижние выносные хвосты букв (р/у/д/ф) и верх Й/Ё (#1978). */
function opticalCenterTruncateOffenders(source: string): number[] {
  const offenders: number[] = [];
  for (const match of source.matchAll(/\bclassName\s*=\s*/g)) {
    const start = match.index + match[0].length;
    const opener = source[start];
    let end = start;
    if (opener === '"' || opener === "'") {
      end = source.indexOf(opener, start + 1);
      if (end === -1) continue;
    } else if (opener === '{') {
      let depth = 0;
      let quote: string | null = null;
      for (let i = start; i < source.length; i += 1) {
        const ch = source[i];
        const next = source[i + 1];
        if (quote) {
          if (ch === '\\') i += 1;
          else if (ch === quote) quote = null;
          continue;
        }
        if (ch === '/' && next === '/') {
          const lineEnd = source.indexOf('\n', i);
          i = lineEnd === -1 ? source.length : lineEnd;
          continue;
        }
        if (ch === '/' && next === '*') {
          const commentEnd = source.indexOf('*/', i + 2);
          i = commentEnd === -1 ? source.length : commentEnd + 1;
          continue;
        }
        if (ch === '"' || ch === "'" || ch === '`') quote = ch;
        else if (ch === '{') depth += 1;
        else if (ch === '}' && --depth === 0) {
          end = i;
          break;
        }
      }
    } else continue;
    const expr = source
      .slice(start, end + 1)
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/[^\n]*/g, '');
    if (
      /(?<![-\w])optical-center(?![-\w])/.test(expr) &&
      /(?<![-\w])truncate(?![-\w])/.test(expr)
    ) {
      offenders.push(source.slice(0, match.index).split('\n').length);
    }
  }
  return offenders;
}

/** Номера строк с троеточием в `*Placeholder`/`search*`-ключах i18n. */
function placeholderOffenders(source: string): number[] {
  const lines: number[] = [];
  for (const [index, line] of source.split('\n').entries()) {
    const key = line.match(/^\s*([A-Za-z0-9_]+)\s*:/)?.[1];
    if (!key) continue;
    const isPlaceholder = /Placeholder/.test(key);
    const isSearch = /^search/i.test(key) && key !== 'searchLoading' && key !== 'searchSearching';
    if (!isPlaceholder && !isSearch) continue;
    if (!/…|\.\.\./.test(line)) continue;
    if (/https?:\/\//.test(line)) continue;
    lines.push(index + 1);
  }
  return lines;
}
