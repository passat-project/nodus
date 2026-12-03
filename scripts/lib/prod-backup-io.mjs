// I/O-помощники резервного копирования прода (#472, #1221):
// потоковый SHA-256, локальный реестр контрольных сумм (0600) и ожидание spawn.
// Вынесены из scripts/prod-backup.mjs, чтобы соблюдать лимит размера файла (I5).

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  createReadStream,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { resolve } from 'node:path';
import { PassThrough } from 'node:stream';
import { pipeline } from 'node:stream/promises';

import { assertSafeBucketName, buildSiloHostEnvUrl } from './prod-backup.mjs';
import { sanitizeEnv } from './prod-deploy-io.mjs';

const SILO_IMAGE = 'pgsty/silo:RELEASE.2026-09-16T00-00-00Z';

/** Потоковый расчёт SHA-256 существующего файла без загрузки в RAM. */
export async function fileSha256(path) {
  const hash = createHash('sha256');
  const tap = new PassThrough();
  tap.on('data', (chunk) => hash.update(chunk));
  await pipeline(createReadStream(path), tap);
  return hash.digest('hex');
}

/** Читает локальный реестр контрольных сумм (или возвращает пустой объект). */
export function readChecksums(path) {
  if (!existsSync(path)) return {};
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    throw new Error(`повреждён реестр контрольных сумм ${path}`);
  }
}

/** Атомарно обновляет локальный реестр контрольных сумм с правами 0600. */
export function updateChecksums(path, { add = {}, remove = [] }) {
  mkdirSync(resolve(path, '..'), { recursive: true, mode: 0o700 });
  const next = { ...readChecksums(path), ...add };
  for (const key of remove) delete next[key];
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
  try {
    chmodSync(tmp, 0o600);
  } catch {
    // Windows ACL наследуется от каталога бэкапов.
  }
  renameSync(tmp, path);
}

/** Ожидает завершение дочернего процесса spawn и возвращает код выхода. */
export function waitExit(child) {
  return new Promise((resolveExit, rejectExit) => {
    child.on('error', rejectExit);
    child.on('close', (code) => resolveExit(code ?? 1));
  });
}

/** Безопасное удаление временного файла без маскировки исходной ошибки. */
export function safeUnlink(path) {
  try {
    if (existsSync(path)) unlinkSync(path);
  } catch {
    // Игнорируем вторичную ошибку очистки временного файла.
  }
}

/** Разбор CLI-флагов вида `--key value` и булевых `--flag`. */
export function parseCliArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i]?.replace(/^--/, '')?.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
    if (!key) continue;
    if (argv[i + 1] === undefined || argv[i + 1].startsWith('--')) {
      out[key] = true;
    } else {
      out[key] = argv[i + 1];
      i += 1;
    }
  }
  return out;
}

/** Признак раннего закрытия stdin/stdout дочернего процесса (`EPIPE` / premature close). */
export function isBrokenPipeError(error) {
  const code = error?.code;
  return code === 'EPIPE' || code === 'ERR_STREAM_PREMATURE_CLOSE';
}

/** Инкрементально зеркалирует бакет SILO с правами 0700/0600 и кредами через MC_HOST_local. */
export function mirrorSilo({ env, envPath, siloDest }) {
  const bucket = assertSafeBucketName(env.STORAGE_BUCKET || 'nodus-files');
  const accessKey = String(env.STORAGE_ACCESS_KEY ?? '');
  const secretKey = String(env.STORAGE_SECRET_KEY ?? '');
  if (!accessKey || !secretKey) {
    throw new Error(
      `для --silo-dest в ${envPath} должны быть заданы STORAGE_ACCESS_KEY и STORAGE_SECRET_KEY`,
    );
  }
  mkdirSync(siloDest, { recursive: true, mode: 0o700 });
  try {
    chmodSync(siloDest, 0o700);
  } catch {
    // Windows ACL не поддерживает POSIX chmod.
  }
  const mcHostLocal = buildSiloHostEnvUrl(accessKey, secretKey);
  execFileSync(
    'docker',
    [
      'run',
      '--rm',
      '--network',
      'nodus_net',
      '-e',
      'MC_HOST_local',
      '-e',
      'STORAGE_BUCKET',
      '-v',
      `${siloDest}:/backup-silo`,
      '--entrypoint',
      '/bin/sh',
      SILO_IMAGE,
      '-c',
      'set -e; umask 077; mcli mirror --overwrite "local/$STORAGE_BUCKET" /backup-silo',
    ],
    {
      stdio: 'inherit',
      env: { ...sanitizeEnv(), MC_HOST_local: mcHostLocal, STORAGE_BUCKET: bucket },
    },
  );
  console.log(`prod-backup: зеркало SILO обновлено в ${siloDest}`);
}
