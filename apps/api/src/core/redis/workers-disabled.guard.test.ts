import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { EventDispatcher } from '../events/event-dispatcher.js';
import { RedisStreamPublisher } from '../events/redis-stream-publisher.js';

const SRC_ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));

/** Рекурсивно собирает все production TS-файлы (без тестов и generated). */
function walkTsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    // Сгенерированное (prisma) и стороннее — не стражаем; иначе скан дерева
    // разрастается и вылезает за таймауты под нагрузкой (#1512).
    if (entry === 'generated' || entry === 'node_modules') continue;
    const full = join(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) {
      out.push(...walkTsFiles(full));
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

describe('Защита CLI от запуска фоновых воркеров и поллеров (NODUS_WORKERS_DISABLED=1, #1264)', () => {
  afterEach(() => {
    delete process.env.NODUS_WORKERS_DISABLED;
  });

  it('RedisStreamPublisher при NODUS_WORKERS_DISABLED=1 не сжигает fanout_at и не запускает таймер', async () => {
    process.env.NODUS_WORKERS_DISABLED = '1';
    const executeRaw = vi.fn();
    const publisher = new RedisStreamPublisher(
      { $executeRaw: executeRaw } as never,
      {} as never,
      { setContext: vi.fn(), info: vi.fn(), warn: vi.fn() } as never,
    );
    await publisher.onModuleInit();
    expect(executeRaw).not.toHaveBeenCalled();
    await publisher.onModuleDestroy();
  });

  it('EventDispatcher при NODUS_WORKERS_DISABLED=1 регистрирует хендлеры, но не запускает фоновый поллер', async () => {
    process.env.NODUS_WORKERS_DISABLED = '1';
    const queryRaw = vi.fn();
    const dispatcher = new EventDispatcher(
      { $queryRaw: queryRaw } as never,
      { getProviders: () => [] } as never,
      { setContext: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } as never,
    );
    dispatcher.onModuleInit();
    expect((dispatcher as unknown as { timer?: unknown }).timer).toBeNull();
    await dispatcher.onModuleDestroy();
  });

  it(
    'каждый BullMQ Worker в apps/api/src обязан проверять isWorkersDisabled()',
    { timeout: 30_000 },
    () => {
      const offenders: string[] = [];
      for (const file of walkTsFiles(SRC_ROOT)) {
        const content = readFileSync(file, 'utf8');
        if (!content.includes("from 'bullmq'")) continue;
        if (!/\bnew Worker\b/.test(content)) continue;
        if (!content.includes('isWorkersDisabled')) {
          offenders.push(relative(SRC_ROOT, file));
        }
      }
      expect(offenders).toEqual([]);
    },
  );
});
