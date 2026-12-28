/**
 * Изоляция Redis интеграционных тестов (#332). Корневой `.env` на машине
 * разработки указывает на Redis живого стека (db0): тестовое приложение
 * писало бы доменные события в боевой стрим (их читает живой gateway) и
 * делило бы очереди BullMQ с живым api — воровство задач в обе стороны
 * (тот же механизм, что у песочницы: nodus-dev-testing). Тест-контур всегда
 * уходит в собственный db, независимо от того, что пришло в env.
 */
export const INTEGRATION_TEST_REDIS_DB = 15;
/** Бакет объектного хранилища тест-контура (#324): тот же MinIO, свой бакет —
 *  файлы тестов не оседают в бакете живого стека. CI — root MinIO (создаёт
 *  бакет сам); машина разработки — учётка тест-контура `STORAGE_TEST_*` с
 *  правами только на этот бакет (бакет и учётку создаёт minio-init). */
export const INTEGRATION_TEST_BUCKET = 'nodus-test-files';

/** Тот же Redis-сервер, но db тест-контура. */
export function isolatedTestRedisUrl(url) {
  const parsed = new URL(url);
  parsed.pathname = `/${INTEGRATION_TEST_REDIS_DB}`;
  return parsed.toString();
}

/** Переписывает `process.env.REDIS_URL` (если задан) на db тест-контура,
 *  бакет хранилища — на бакет тест-контура, а учётку хранилища — на учётку
 *  тест-контура, если она задана (`STORAGE_TEST_*`, машина разработки: учётка
 *  api в тестовый бакет не пускает). */
export function isolateIntegrationEnv() {
  if (process.env.REDIS_URL) {
    process.env.REDIS_URL = isolatedTestRedisUrl(process.env.REDIS_URL);
  }
  process.env.STORAGE_BUCKET = INTEGRATION_TEST_BUCKET;
  if (process.env.STORAGE_TEST_ACCESS_KEY && process.env.STORAGE_TEST_SECRET_KEY) {
    if (process.env.STORAGE_TEST_ACCESS_KEY === process.env.STORAGE_ACCESS_KEY) {
      throw new Error(
        'STORAGE_TEST_ACCESS_KEY совпадает с учёткой api — нужна отдельная учётка тест-контура (#324)',
      );
    }
    process.env.STORAGE_ACCESS_KEY = process.env.STORAGE_TEST_ACCESS_KEY;
    process.env.STORAGE_SECRET_KEY = process.env.STORAGE_TEST_SECRET_KEY;
  }
}

/**
 * Безопасный дефолт воркеров Vitest на машине разработки (#1986).
 * На 16-ядерном/32-поточном ПК дефолтный `cpus - 1` (31 воркер) в одном прогоне
 * полностью забивает CPU, провоцирует таймауты и мешает параллельным сессиям.
 * Потолок 4 воркера даёт ~5 комфортных одновременных прогонов без тормозов ОС.
 */
export const DEFAULT_LOCAL_VITEST_MAX_WORKERS = 4;

/**
 * Верхняя граница ручного переопределения `NODUS_VITEST_MAX_WORKERS`,
 * чтобы опечатка в env не породила сотни Node-процессов.
 */
const MAX_OVERRIDE_VITEST_WORKERS = 32;

/** Проверяет, запущен ли процесс в CI (значения `false`/`0`/пусто считаются локальными). */
function isCiEnvironment(env) {
  const raw = env?.CI;
  if (raw === undefined || raw === null) return false;
  const normalized = String(raw).trim().toLowerCase();
  return normalized !== '' && normalized !== 'false' && normalized !== '0';
}

/**
 * Вычисляет `maxWorkers` для unit-конфигов Vitest (#1986):
 * - в CI возвращает `undefined` (раннер использует доступный максимум);
 * - локально читает `NODUS_VITEST_MAX_WORKERS` (целое число 1..32),
 *   иначе возвращает `DEFAULT_LOCAL_VITEST_MAX_WORKERS` (4).
 */
export function resolveLocalMaxWorkers(env = process.env) {
  if (isCiEnvironment(env)) return undefined;
  const raw = env?.NODUS_VITEST_MAX_WORKERS;
  if (raw !== undefined && String(raw).trim() !== '') {
    const parsed = Number(raw);
    if (Number.isInteger(parsed) && parsed >= 1 && parsed <= MAX_OVERRIDE_VITEST_WORKERS) {
      return parsed;
    }
  }
  return DEFAULT_LOCAL_VITEST_MAX_WORKERS;
}

/** Громкий отказ, если тест-контур всё-таки смотрит в чужой Redis db или бакет
 *  (конфиг без `isolateIntegrationEnv`, ручной запуск с env). */
export function assertIsolatedTestEnv() {
  const url = process.env.REDIS_URL;
  if (url && new URL(url).pathname !== `/${INTEGRATION_TEST_REDIS_DB}`) {
    throw new Error(
      `REDIS_URL указывает не на db ${INTEGRATION_TEST_REDIS_DB} тест-контура — интеграционный тест писал бы в Redis живого стека (#332)`,
    );
  }
  // Строго: пустой бакет = дефолт `nodus-files` (бакет живого стека).
  if (process.env.STORAGE_BUCKET !== INTEGRATION_TEST_BUCKET) {
    throw new Error(
      `STORAGE_BUCKET не ${INTEGRATION_TEST_BUCKET} — интеграционный тест писал бы файлы в бакет живого стека (#324)`,
    );
  }
}
