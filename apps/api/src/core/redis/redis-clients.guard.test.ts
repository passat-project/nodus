import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

import { describe, expect, it } from 'vitest';

const API_SRC_ROOT = join(import.meta.dirname, '..', '..');

/** Рекурсивно собирает продакшн-.ts файлы в apps/api/src (без тестов и generated). */
function collectSourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    if (entry === 'generated' || entry === 'node_modules') continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      out.push(...collectSourceFiles(full));
    } else if (
      entry.endsWith('.ts') &&
      !entry.endsWith('.test.ts') &&
      !entry.endsWith('.spec.ts')
    ) {
      out.push(full);
    }
  }
  return out;
}

describe('страж Redis-клиентов в apps/api', () => {
  // Скан читает и regex-ит всё дерево apps/api/src: в полном прогоне под
  // параллельными воркерами он выходит за дефолтные 5 с Vitest и падает без
  // всякого нарушения стража (#1512) — законно долгий тест.
  it(
    'ни один сервис вне redis-connection.ts не создаёт голый new Redis() или .duplicate() без обработчика error',
    { timeout: 30_000 },
    () => {
      const violations: string[] = [];
      for (const file of collectSourceFiles(API_SRC_ROOT)) {
        const rel = relative(API_SRC_ROOT, file).replace(/\\/g, '/');
        if (rel === 'core/redis/redis-connection.ts') continue;
        const content = readFileSync(file, 'utf8');
        if (/\bnew\s+Redis\s*\(/.test(content)) {
          violations.push(`${rel}: прямое new Redis() — используйте createRedisClient()`);
        }
        if (/\.connection\.duplicate\s*\(/.test(content)) {
          violations.push(`${rel}: прямое .duplicate() — используйте duplicateRedisClient()`);
        }
      }
      expect(violations).toEqual([]);
    },
  );
});
