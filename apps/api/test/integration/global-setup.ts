import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { config as loadEnv } from 'dotenv';
import { INTEGRATION_TEST_BUCKET, isolatedTestRedisUrl } from '@nodus/config/test-env';

import { ensureTestDatabase, resetManagementTestRoots } from './test-db.js';

const APP_ROOT = fileURLToPath(new URL('../../', import.meta.url));

// globalSetup живёт в отдельном процессе: config-файл уже прочитал .env, но
// сюда его изменения не доезжают — подхватываем сами. Storage-креды не
// переопределяем: config мог уже сделать это, повторный isolate бросил бы
// «учётка совпадает»; сиду нужны только БД/Redis/бакет.
loadEnv({ path: new URL('../../../../.env', import.meta.url) });
process.env.STORAGE_BUCKET = INTEGRATION_TEST_BUCKET;
if (process.env.REDIS_URL) process.env.REDIS_URL = isolatedTestRedisUrl(process.env.REDIS_URL);

/**
 * Один сид на тестовую БД/шард (#1286, канон #1218): до появления демо-корня
 * «ПассатПроект» directory-наборы создавали временный `Компания <uuid>`, и
 * следующий за ними `auth` видел два management-корня. Готовим БД, чистим
 * временные корни прошлых прогонов и сеем один раз до всех файлов.
 */
export default async function globalSetup(): Promise<void> {
  const testUrl = await ensureTestDatabase(APP_ROOT);
  process.env.DATABASE_URL = testUrl;
  // Миграции уже применены здесь: файлы в этом шарде их не повторяют.
  process.env.NODUS_TEST_DB_MIGRATED = '1';

  await resetManagementTestRoots(testUrl);
  execSync('pnpm exec prisma db seed', {
    cwd: APP_ROOT,
    env: {
      ...process.env,
      DATABASE_URL: testUrl,
      SEED_ADMIN_PASSWORD: process.env.SEED_ADMIN_PASSWORD ?? 'test-admin-password',
      SEED_DEMO_PASSWORD: process.env.SEED_DEMO_PASSWORD ?? 'test-demo-password',
    },
    stdio: 'inherit',
  });
}
