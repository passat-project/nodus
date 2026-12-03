// I/O-помощники резервного копирования прода (#472, #1221):
// потоковый SHA-256, локальный реестр контрольных сумм (0600) и ожидание spawn.
// Вынесены из scripts/prod-backup.mjs, чтобы соблюдать лимит размера файла (I5).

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
