import 'reflect-metadata';
import { config as loadEnv } from 'dotenv';
import { fileURLToPath } from 'node:url';
import { searchSourceTypeSchema, type SearchSourceType } from '@nodus/contracts';

/**
 * Бэкфилл поисковой проекции (#952, Р16): `pnpm search:reindex [--type=task]
 * [--rebuild]`.
 *
 * `scan` провайдеров идёт пачками 500, upsert идемпотентен — повторный прогон
 * не меняет количество строк. `--rebuild` удаляет строки типа перед сканом
 * (окно неполной выдачи — только обслуживание). После выкатки — шаг runbook:
 * прогнать CLI и проверить `GET /api/v1/search?q=<известная строка>`.
 *
 * Запуск: DATABASE_URL указывает на целевую БД (песочница `nodus_night` или
 * прод через runbook). `.env` подхватывается до импорта AppModule — конфиги
 * модулей читают env на импорте (auth.config бросает без JWT_SECRET).
 */
loadEnv({ path: fileURLToPath(new URL('../../../../../../.env', import.meta.url)) });
// Обслуживающий CLI не должен поднимать IMAP-клиент и вторые экземпляры BullMQ-воркеров (#1264).
process.env.MAIL_RECEPTION_DISABLED = '1';
process.env.NODUS_WORKERS_DISABLED = '1';

const { NestFactory } = await import('@nestjs/core');
const { AppModule } = await import('../../../app.module.js');
const { PrismaService } = await import('../../../core/database/prisma.service.js');
const { SearchSourceRegistry } = await import('../../../core/ports/search-source.registry.js');
const { SearchIndexRepository } = await import('../search-index.repository.js');
const { SearchIndexService } = await import('../search-index.service.js');

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const typeArg = args.find((arg) => arg.startsWith('--type='))?.slice('--type='.length);
  const rebuild = args.includes('--rebuild');
  // По умолчанию `search:reindex` не заливает сотни тысяч задач в `search-embed` (#1861);
  // для векторизации используйте `search:embed-backfill` или явный `--with-embed`.
  const withEmbed = args.includes('--with-embed') && !args.includes('--no-embed');
  const requestedTypes: SearchSourceType[] = [];
  if (typeArg !== undefined) {
    const parts = typeArg
      .split(',')
      .map((part) => part.trim())
      .filter((part) => part !== '');
    if (parts.length === 0) {
      throw new Error(
        'Пустой параметр --type=: укажите один или несколько типов через запятую (task|letter|message|project|project_node|employee|kb_page|file)',
      );
    }
    for (const part of parts) {
      const parsed = searchSourceTypeSchema.safeParse(part);
      if (!parsed.success) {
        throw new Error(
          `Неизвестный тип «${part}»: task|letter|message|project|project_node|employee|kb_page|file`,
        );
      }
      if (!requestedTypes.includes(parsed.data)) requestedTypes.push(parsed.data);
    }
  }

  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error', 'warn'] });
  try {
    const index = app.get(SearchIndexService);
    const indexRepo = app.get(SearchIndexRepository);
    const registry = app.get(SearchSourceRegistry);
    const prisma = app.get(PrismaService);

    const types: SearchSourceType[] =
      requestedTypes.length > 0
        ? requestedTypes
        : registry.all().map((provider) => provider.searchSourceType);
    if (types.length === 0) {
      throw new Error('Ни один провайдер источников не зарегистрирован');
    }

    await indexRepo.pruneExpiredTombstones();
    for (const type of types) {
      // Mark-and-sweep для `--rebuild` (#1709): живой индекс не обнуляется до скана —
      // сначала обновляем все актуальные строки, затем удаляем нетронутые старше `startedAt`.
      const startedAt = rebuild ? await indexRepo.dbNow() : null;
      const processed = await index.scan(type, { enqueueEmbed: withEmbed });
      if (rebuild && startedAt) {
        const swept = await indexRepo.sweepStaleBefore(type, startedAt);
        // Удаляем осиротевшие векторные чанки удалённых источников при полном перестроении (#1264).
        await prisma.$executeRaw`
          DELETE FROM search_chunks sc
          WHERE sc.source_type = ${type}
            AND NOT EXISTS (
              SELECT 1 FROM search_documents d
              WHERE d.source_type = sc.source_type AND d.source_id = sc.source_id
            )
        `;
        console.log(`${type}: ${processed} (удалено устаревших: ${swept})`);
      } else {
        console.log(`${type}: ${processed}`);
      }
    }
    const total = await prisma.searchDocument.count();
    console.log(`search_documents всего: ${total}`);
  } finally {
    await app.close();
    // app.close() не рвёт фоновые Redis/BullMQ-соединения модулей — процесс
    // остаётся жить после работы (наблюдалось зависание CLI на 7+ минут).
    // Выход — в then/catch ниже: тут exit выдал бы 0 и на ошибке (catch
    // main() уже не выполнится).
  }
}

main()
  .then(() => process.exit(0))
  .catch((error: unknown) => {
    console.error(error);
    process.exit(1);
  });
