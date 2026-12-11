#!/usr/bin/env node
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { DEFAULT_BUNDLE_BUDGET, evaluateWebBundleBudget } from './lib/bundle-size.mjs';

/**
 * CI-страж размера стартового JS-чанка SPA (`pnpm bundle:check`, #1432).
 * Запускается сразу после `pnpm build` и блокирует PR при возврате тяжёлых
 * ленивых библиотек в стартовый бандл `apps/web/dist/assets/index-*.js`.
 */
const repoRoot = resolve(fileURLToPath(new URL('..', import.meta.url)));
const assetsDir = resolve(repoRoot, 'apps/web/dist/assets');

const budget = {
  maxEntryRawKb: Number(process.env.BUNDLE_MAX_RAW_KB ?? DEFAULT_BUNDLE_BUDGET.maxEntryRawKb),
  maxEntryGzipKb: Number(process.env.BUNDLE_MAX_GZIP_KB ?? DEFAULT_BUNDLE_BUDGET.maxEntryGzipKb),
};

const result = evaluateWebBundleBudget(assetsDir, budget);
if (result.entry) {
  console.log(
    `[bundle-gate] ${result.entry.file}: raw=${result.entry.rawKb} КБ (лимит ${budget.maxEntryRawKb} КБ), ` +
      `gzip=${result.entry.gzipKb} КБ (лимит ${budget.maxEntryGzipKb} КБ)`,
  );
}

if (!result.ok) {
  for (const err of result.errors) {
    console.error(`[bundle-gate] ОШИБКА: ${err}`);
  }
  process.exit(1);
}
console.log('[bundle-gate] OK — стартовый чанк в пределах бюджета.');
