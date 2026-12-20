// I/O-помощники резервного копирования прода (#472, #1221, #1706 W17-24, W17-25):
// потоковый SHA-256, атомарный локальный реестр контрольных сумм (0600), проверка
// точки монтирования NAS, ожидание spawn с таймаутом и зеркалирование SILO под uid:gid оператора.

import { execFileSync, spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import {
  chmodSync,
  createReadStream,
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  unlinkSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { PassThrough } from 'node:stream';
import { pipeline } from 'node:stream/promises';

import { writeFileAtomically } from './fs-lock.mjs';
import { assertSafeBucketName, buildSiloHostEnvUrl, detectLinuxMountRoot } from './prod-backup.mjs';
import { sanitizeEnv } from './prod-deploy-io.mjs';

const SILO_IMAGE = 'pgsty/silo:RELEASE.2026-09-16T00-00-00Z';
/** Таймаут зеркалирования SILO по умолчанию (60 мин, W17-24). */
export const DEFAULT_SILO_MIRROR_TIMEOUT_MS = 60 * 60_000;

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

/** Атомарно обновляет локальный реестр контрольных сумм с правами 0600 (W17-24). */
export function updateChecksums(path, { add = {}, remove = [] }) {
  mkdirSync(resolve(path, '..'), { recursive: true, mode: 0o700 });
  const next = { ...readChecksums(path), ...add };
  for (const key of remove) delete next[key];
  writeFileAtomically(path, `${JSON.stringify(next, null, 2)}\n`, 0o600);
}

/** Ожидает завершение дочернего процесса spawn и возвращает код выхода. */
export function waitExit(child) {
  return new Promise((resolveExit, rejectExit) => {
    child.on('error', rejectExit);
    child.on('close', (code) => resolveExit(code ?? 1));
  });
}

/** Принудительно удаляет зависший Docker-контейнер по имени (best-effort при таймауте). */
export function forceRemoveContainer(containerName) {
  if (!containerName) return;
  try {
    spawnSync('docker', ['rm', '-f', containerName], {
      stdio: 'ignore',
      timeout: 15_000,
      env: sanitizeEnv(),
    });
  } catch {
    // Игнорируем вторичную ошибку при очистке контейнера.
  }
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

/**
 * Защита от переполнения корневого диска `/` при отвале сетевой шары NAS (W17-24):
 * проверяет, что точка монтирования (переданная в `--require-mount` или автоматически
 * определённая для путей `/mnt/<name>` / `/media/<name>`) существует и находится на
 * отдельном устройстве (`stat.dev !== parent.dev`) либо содержит маркер `.nodus-backup-mount`.
 */
export function assertBackupMountReady({
  targetPaths = [],
  requireMount = null,
  allowRootFs = false,
  platform = process.platform,
  statFn = statSync,
  existsFn = existsSync,
} = {}) {
  const mountPoints = new Set();
  if (requireMount) {
    mountPoints.add(resolve(String(requireMount)));
  } else if (platform !== 'win32' && !allowRootFs) {
    for (const p of targetPaths) {
      const detected = detectLinuxMountRoot(p);
      if (detected) mountPoints.add(detected);
    }
  }
  for (const mountPoint of mountPoints) {
    if (!existsFn(mountPoint)) {
      throw new Error(
        `точка монтирования бэкапа «${mountPoint}» не найдена — запись на локальный диск остановлена (W17-24)`,
      );
    }
    if (existsFn(join(mountPoint, '.nodus-backup-mount'))) continue;
    const parent = dirname(mountPoint);
    if (parent !== mountPoint && statFn(mountPoint).dev === statFn(parent).dev) {
      throw new Error(
        `каталог «${mountPoint}» не примонтирован как отдельная ФС (совпадает dev с «${parent}» и нет маркера .nodus-backup-mount) — бэкап остановлен во избежание переполнения корневого диска`,
      );
    }
  }
}

/** Строит аргументы `docker run` для `mirrorSilo` с `--user uid:gid` на POSIX (W17-25) и `--name` для таймаута. */
export function buildMirrorSiloDockerArgs({
  siloDest,
  containerName,
  uid = typeof process.getuid === 'function' ? process.getuid() : null,
  gid = typeof process.getgid === 'function' ? process.getgid() : null,
}) {
  const userArgs =
    Number.isInteger(uid) && Number.isInteger(gid)
      ? ['--user', `${uid}:${gid}`, '-e', 'HOME=/tmp']
      : [];
  return [
    'run',
    '--rm',
    '--name',
    containerName,
    '--network',
    'nodus_net',
    ...userArgs,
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
  ];
}

/** Инкрементально зеркалирует бакет SILO с правами оператора, кредами через env и таймаутом (W17-24, W17-25). */
export function mirrorSilo({ env, envPath, siloDest, timeoutMs = DEFAULT_SILO_MIRROR_TIMEOUT_MS }) {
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
  const containerName = `nodus_backup_silo_${randomBytes(4).toString('hex')}`;
  const dockerArgs = buildMirrorSiloDockerArgs({ siloDest, containerName });
  try {
    execFileSync('docker', dockerArgs, {
      stdio: 'inherit',
      timeout: timeoutMs,
      env: { ...sanitizeEnv(), MC_HOST_local: mcHostLocal, STORAGE_BUCKET: bucket },
    });
  } catch (error) {
    forceRemoveContainer(containerName);
    throw error;
  }
  console.log(`prod-backup: зеркало SILO обновлено в ${siloDest}`);
}
