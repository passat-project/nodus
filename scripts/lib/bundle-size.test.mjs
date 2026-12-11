import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';

import { evaluateWebBundleBudget } from './bundle-size.mjs';

describe('evaluateWebBundleBudget (#1432 Bundle Size Gate)', () => {
  it('пропускает стартовый чанк в пределах raw и gzip бюджета', () => {
    const dir = mkdtempSync(join(tmpdir(), 'nodus-bundle-ok-'));
    try {
      writeFileSync(join(dir, 'index-abc123.js'), 'export const ok = 1;\n'.repeat(200));
      const result = evaluateWebBundleBudget(dir, { maxEntryRawKb: 50, maxEntryGzipKb: 20 });
      assert.equal(result.ok, true);
      assert.equal(result.errors.length, 0);
      assert.equal(result.entry?.file, 'index-abc123.js');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('ловит искусственную регрессию raw и gzip бюджета', () => {
    const dir = mkdtempSync(join(tmpdir(), 'nodus-bundle-fail-'));
    try {
      // Несжимаемая псевдослучайная строка гарантированно пробивает и raw, и gzip пороги.
      let payload = '';
      for (let i = 0; i < 5000; i += 1) {
        payload += `const v${i} = "${(i * 2654435761).toString(36)}";\n`;
      }
      writeFileSync(join(dir, 'index-heavy999.js'), payload);
      const result = evaluateWebBundleBudget(dir, { maxEntryRawKb: 50, maxEntryGzipKb: 10 });
      assert.equal(result.ok, false);
      assert.equal(result.errors.length, 2);
      assert.match(result.errors[0], /raw-бюджет/);
      assert.match(result.errors[1], /gzip-бюджет/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('падает при отсутствии стартового чанка index-*.js', () => {
    const dir = mkdtempSync(join(tmpdir(), 'nodus-bundle-empty-'));
    try {
      writeFileSync(join(dir, 'vendor-123.js'), 'export {};');
      const result = evaluateWebBundleBudget(dir);
      assert.equal(result.ok, false);
      assert.match(result.errors[0], /не найден/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
