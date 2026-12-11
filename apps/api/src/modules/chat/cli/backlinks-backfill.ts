import 'reflect-metadata';
import { config as loadEnv } from 'dotenv';
import { fileURLToPath } from 'node:url';

/**
 * Идемпотентный CLI бэкфилла проекции `message_entity_mentions` (#1395):
 * проходит по всем живым сообщениям (`deletedAt IS NULL AND obliterated = false`,
 * не опросы), извлекает ссылки единым парсером `extractEntityMentions` и пишет их
 * через `BacklinksWriteRepository.backfillAll()` с `skipDuplicates: true`.
 *
 * Запуск: `pnpm --filter @nodus/api backlinks:backfill`.
 */
loadEnv({ path: fileURLToPath(new URL('../../../../../../.env', import.meta.url)) });
process.env.MAIL_RECEPTION_DISABLED = '1';
process.env.NODUS_WORKERS_DISABLED = '1';

const { NestFactory } = await import('@nestjs/core');
const { AppModule } = await import('../../../app.module.js');
const { BacklinksWriteRepository } = await import('../backlinks/backlinks-write.repository.js');

async function main(): Promise<void> {
  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: ['error', 'warn'],
  });
  try {
    const repo = app.get(BacklinksWriteRepository);
    const { scanned, inserted } = await repo.backfillAll(500);
    console.log(`[backlinks:backfill] done: scanned=${scanned}, inserted=${inserted}`);
  } finally {
    await app.close();
  }
}

main()
  .then(() => process.exit(0))
  .catch((err: unknown) => {
    console.error('[backlinks:backfill] failed:', err);
    process.exit(1);
  });
