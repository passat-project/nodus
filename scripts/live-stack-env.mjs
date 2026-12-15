/**
 * Изоляция окружения песочницы live-stack (вынесено из live-stack.mjs, I5):
 * чтение .env, имя базы из URL и собственные секреты подписи (#247).
 */
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/** Корневой .env (без dotenv-зависимости: простой парсер KEY=VALUE). */
export function loadDotEnv(root) {
  const file = path.join(root, '.env');
  const env = {};
  if (!fs.existsSync(file)) return env;
  for (const line of fs.readFileSync(file, 'utf-8').split(/\r?\n/)) {
    if (line.trim().startsWith('#')) continue;
    const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (match) env[match[1]] = match[2];
  }
  return env;
}

/**
 * Почтовый контур песочницы — ТОЛЬКО тестовые ящики (`MAIL_TEST_*` и `SYSTEM_MAIL_TEST_*`):
 * боевые креды из `.env` владельца не пробрасываются, чтобы песочница не стучалась в
 * боевой Kerio и не вызывала анти-брутфорс (#56, #991). При отсутствии
 * `SYSTEM_MAIL_TEST_SMTP_*` системная почта песочницы работает в `stub` с локальным URL.
 */
export function sandboxMailEnv(dotenv, webPort = 4173) {
  const publicUrl = `http://localhost:${webPort}`;
  const systemEnv = dotenv.SYSTEM_MAIL_TEST_SMTP_HOST
    ? {
        SYSTEM_MAIL_SMTP_HOST: dotenv.SYSTEM_MAIL_TEST_SMTP_HOST,
        SYSTEM_MAIL_SMTP_PORT: dotenv.SYSTEM_MAIL_TEST_SMTP_PORT ?? '587',
        SYSTEM_MAIL_SMTP_USER: dotenv.SYSTEM_MAIL_TEST_SMTP_USER,
        SYSTEM_MAIL_SMTP_PASSWORD: dotenv.SYSTEM_MAIL_TEST_SMTP_PASSWORD,
        SYSTEM_MAIL_FROM_ADDRESS:
          dotenv.SYSTEM_MAIL_TEST_FROM_ADDRESS || dotenv.SYSTEM_MAIL_TEST_SMTP_USER,
        SYSTEM_MAIL_FROM_NAME: dotenv.SYSTEM_MAIL_TEST_FROM_NAME || 'Nodus',
        SYSTEM_MAIL_REPLY_TO: '',
        SYSTEM_MAIL_MODE: '',
        APP_PUBLIC_URL: publicUrl,
      }
    : {
        SYSTEM_MAIL_SMTP_HOST: '',
        SYSTEM_MAIL_SMTP_USER: '',
        SYSTEM_MAIL_SMTP_PASSWORD: '',
        SYSTEM_MAIL_FROM_ADDRESS: '',
        SYSTEM_MAIL_REPLY_TO: '',
        SYSTEM_MAIL_MODE: 'stub',
        APP_PUBLIC_URL: publicUrl,
      };
  return {
    ...(dotenv.MAIL_TEST_IMAP_HOST
      ? {
          MAIL_IMAP_HOST: dotenv.MAIL_TEST_IMAP_HOST,
          MAIL_IMAP_PORT: dotenv.MAIL_TEST_IMAP_PORT,
          MAIL_IMAP_USER: dotenv.MAIL_TEST_IMAP_USER,
          MAIL_IMAP_PASSWORD: dotenv.MAIL_TEST_IMAP_PASSWORD,
        }
      : {}),
    ...(dotenv.MAIL_TEST_SMTP_HOST
      ? {
          MAIL_SMTP_HOST: dotenv.MAIL_TEST_SMTP_HOST,
          MAIL_SMTP_PORT: dotenv.MAIL_TEST_SMTP_PORT,
          MAIL_SMTP_USER: dotenv.MAIL_TEST_SMTP_USER,
          MAIL_SMTP_PASSWORD: dotenv.MAIL_TEST_SMTP_PASSWORD,
          MAIL_FROM: dotenv.MAIL_TEST_SMTP_USER,
        }
      : {}),
    ...systemEnv,
  };
}

/** Имя базы из DATABASE_URL (pathname, не подстрока: `?x=/nodus_night` не
 *  должен выдавать прод-базу за песочную). */
export function dbName(url) {
  try {
    return new URL(url).pathname.replace(/^\//, '');
  } catch {
    return '';
  }
}

/** Секреты подписи песочницы (#247, security-ревью): НЕ из `.env` — там
 *  прод-значения. С общим JWT_SECRET токен песочницы (тестовые пароли
 *  публичны) принимал бы прод: JwtAuthGuard верит правам из payload.
 *  Генерируются один раз в gitignored `.live-stack/secrets.json`. */
export function sandboxSecrets(dotenv, stateDir) {
  const secretsFile = path.join(stateDir, 'secrets.json');
  const keys = ['JWT_SECRET', 'STORAGE_URL_SECRET'];
  let secrets = {};
  if (fs.existsSync(secretsFile)) secrets = JSON.parse(fs.readFileSync(secretsFile, 'utf8'));
  let changed = false;
  for (const key of keys) {
    if (!secrets[key]) {
      secrets[key] = randomBytes(32).toString('hex');
      changed = true;
    }
    if (dotenv[key] && secrets[key] === dotenv[key]) {
      throw new Error(`секрет песочницы ${key} совпадает с .env (прод) — удалите ${secretsFile}`);
    }
  }
  if (changed) {
    fs.mkdirSync(stateDir, { recursive: true });
    fs.writeFileSync(secretsFile, JSON.stringify(secrets, null, 2));
  }
  return secrets;
}
