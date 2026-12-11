import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';

/**
 * Пороги бюджета стартового JS-чанка SPA (`apps/web/dist/assets/index-*.js`, #1432).
 * Текущий базис после оптимизации #1431: ~4 641 КБ raw / ~1 302 КБ gzip.
 * Небольшой буфер (~5%) пропускает обычные продуктовые задачи, но гарантированно
 * ловит случайный возврат тяжёлых ленивых библиотек (`@xyflow`, `@tiptap`, `mermaid`)
 * в стартовый бандл.
 */
export const DEFAULT_BUNDLE_BUDGET = {
  maxEntryRawKb: 4_900,
  maxEntryGzipKb: 1_400,
};

const ENTRY_JS_RE = /^index-[^/\\]+\.js$/;

/** Переводит байты в килобайты (десятичные/1024, как в отчёте Vite — KiB с округлением до 0.1). */
export function bytesToKb(bytes) {
  return Math.round((bytes / 1024) * 10) / 10;
}

/**
 * Измеряет стартовый JS-чанк (`index-*.js`) в каталоге собранных ассетов Vite
 * и сверяет его raw и gzip размеры с бюджетом.
 */
export function evaluateWebBundleBudget(assetsDir, budget = DEFAULT_BUNDLE_BUDGET) {
  let files;
  try {
    files = readdirSync(assetsDir);
  } catch (error) {
    return {
      ok: false,
      errors: [
        `Каталог собранных ассетов не найден: ${assetsDir} (${String(error?.message ?? error)})`,
      ],
      entry: null,
    };
  }

  const entryCandidates = files.filter((file) => ENTRY_JS_RE.test(file)).sort();
  if (entryCandidates.length === 0) {
    return {
      ok: false,
      errors: [`Стартовый JS-чанк index-*.js не найден в ${assetsDir}`],
      entry: null,
    };
  }

  // Если в каталоге несколько index-*.js (например, кэш), берём самый крупный — это основной entry.
  let entry = null;
  for (const file of entryCandidates) {
    const buf = readFileSync(join(assetsDir, file));
    const rawKb = bytesToKb(buf.byteLength);
    if (!entry || rawKb > entry.rawKb) {
      const gzipKb = bytesToKb(gzipSync(buf, { level: 9 }).byteLength);
      entry = { file, rawBytes: buf.byteLength, rawKb, gzipKb };
    }
  }

  const errors = [];
  if (entry.rawKb > budget.maxEntryRawKb) {
    errors.push(
      `Стартовый чанк ${entry.file} превысил raw-бюджет: ${entry.rawKb} КБ > ${budget.maxEntryRawKb} КБ`,
    );
  }
  if (entry.gzipKb > budget.maxEntryGzipKb) {
    errors.push(
      `Стартовый чанк ${entry.file} превысил gzip-бюджет: ${entry.gzipKb} КБ > ${budget.maxEntryGzipKb} КБ`,
    );
  }

  return { ok: errors.length === 0, errors, entry };
}
