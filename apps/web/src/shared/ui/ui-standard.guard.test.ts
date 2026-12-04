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
  it('токены цвета: semantic-классы объявлены в @theme globals.css', () => {
    const css = readFileSync(join(ROOT, 'packages/ui/src/styles/globals.css'), 'utf8');
    const declared = new Set(
      [...css.matchAll(/--(?:color-)?([a-z0-9-]+)\s*:/g)].map((match) => match[1]),
    );
    const semantic =
      /(?:bg|text|border|ring|fill|stroke)-(danger|success|warning|info|primary|secondary|muted|accent|destructive|card|popover|background|foreground|border|input|ring|sidebar|chat|bubble|tone|file)(?:-[a-z0-9]+)*/g;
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
      const source = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
      for (const match of source.matchAll(semantic)) {
        const token = match[0].replace(/^(bg|text|border|ring|fill|stroke)-/, '');
        if (!declared.has(token)) bad.push(`${relative(ROOT, file)}: ${match[0]}`);
      }
    }
    expect([...new Set(bad)].sort()).toEqual([]);
  });

  it('плейсхолдеры: нет троеточий в ru*.ts (примеры URL допускаются)', () => {
    const files = walk(join(ROOT, 'packages/contracts/src/i18n'), (path) => /ru.*\.ts$/.test(path));
    const bad: string[] = [];
    for (const file of files) {
      for (const [index, line] of readFileSync(file, 'utf8').split('\n').entries()) {
        if (!/Placeholder/.test(line)) continue;
        if (!/…|\.\.\./.test(line)) continue;
        if (/https?:\/\//.test(line)) continue;
        bad.push(`${relative(ROOT, file)}:${index + 1}: ${line.trim()}`);
      }
    }
    expect(bad).toEqual([]);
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

  it('ширины пикеров: нет ручных w-72/w-80/w-[26rem] у оболочки и комбобоксов', () => {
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
  });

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
