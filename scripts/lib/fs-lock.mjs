// Эксклюзивные файловые блокировки и атомарная запись файлов для прод-скриптов (#1706, W17-23, W17-24).
// Исключают гонки параллельных деплоев/бэкапов, коллизии фиксированных `.tmp` и symlink-атаки.

import { randomBytes } from 'node:crypto';
import {
  closeSync,
  constants,
  fchmodSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname } from 'node:path';

/** Проверяет, жив ли процесс с указанным PID на текущем хосте. */
function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM означает, что процесс существует, но принадлежит другому пользователю.
    return error?.code === 'EPERM';
  }
}

/**
 * Берёт эксклюзивный файловый lock через `O_CREAT | O_EXCL | O_WRONLY`.
 * При `EEXIST` проверяет, не устарел ли lock (мёртвый PID или возраст > `staleMs`):
 * устаревший lock автоматически снимается, живой — немедленно отклоняет конкурентный запуск.
 * Возвращает функцию освобождения `release()` для вызова в `finally`.
 */
export function acquireFileLock(lockPath, { staleMs = 2 * 60 * 60_000, label = 'операция' } = {}) {
  mkdirSync(dirname(lockPath), { recursive: true, mode: 0o700 });
  const flags =
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0);
  const token = randomBytes(8).toString('hex');
  const payload = `${JSON.stringify({ pid: process.pid, token, startedAt: new Date().toISOString() })}\n`;

  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const fd = openSync(lockPath, flags, 0o600);
      try {
        writeFileSync(fd, payload, 'utf8');
      } finally {
        closeSync(fd);
      }
      let released = false;
      return () => {
        if (released) return;
        released = true;
        try {
          // Удаляем lock только если файл всё ещё принадлежит текущему владельцу (защита от гонки после staleMs).
          const current = JSON.parse(readFileSync(lockPath, 'utf8'));
          if (current?.token === token) {
            rmSync(lockPath, { force: true });
          }
        } catch {
          // Не маскируем исходную ошибку при освобождении lock-файла.
        }
      };
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error;
      let existingPid = null;
      let startedAt = '';
      let isStale = false;
      try {
        const meta = JSON.parse(readFileSync(lockPath, 'utf8'));
        existingPid = Number(meta?.pid);
        startedAt = String(meta?.startedAt ?? '');
        const ageMs = Date.now() - statSync(lockPath).mtimeMs;
        if ((Number.isInteger(existingPid) && !isPidAlive(existingPid)) || ageMs > staleMs) {
          isStale = true;
        }
      } catch {
        // Нечитаемый/пустой lock-файл старше 10 с считаем брошенным после аварийного обрыва.
        try {
          if (Date.now() - statSync(lockPath).mtimeMs > 10_000) isStale = true;
        } catch {
          isStale = true;
        }
      }
      if (isStale && attempt === 0) {
        try {
          rmSync(lockPath, { force: true });
        } catch {
          // Игнорируем гонку удаления и пробуем захватить повторно.
        }
        continue;
      }
      throw new Error(
        `${label} уже выполняется (lock ${lockPath}${existingPid ? `, pid=${existingPid}` : ''}${startedAt ? `, старт=${startedAt}` : ''})`,
        { cause: error },
      );
    }
  }
  throw new Error(`не удалось захватить lock ${lockPath}`);
}

/**
 * Атомарно записывает текстовый файл через уникальный `.tmp-<rand>` с `O_CREAT | O_EXCL | O_NOFOLLOW`,
 * выставляет права по дескриптору (`fchmodSync`) и переименовывает в целевой путь.
 */
export function writeFileAtomically(filePath, content, mode = 0o600) {
  mkdirSync(dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.tmp-${randomBytes(8).toString('hex')}`;
  const openFlags =
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0);

  let fd = null;
  let renamed = false;
  try {
    fd = openSync(tmpPath, openFlags, mode);
    writeFileSync(fd, content, 'utf8');
    try {
      fchmodSync(fd, mode);
    } catch {
      // На Windows fchmod не управляет ACL.
    }
    closeSync(fd);
    fd = null;
    renameSync(tmpPath, filePath);
    renamed = true;
  } finally {
    if (fd !== null) {
      try {
        closeSync(fd);
      } catch {
        // Игнорируем вторичную ошибку закрытия fd.
      }
    }
    if (!renamed) {
      try {
        rmSync(tmpPath, { force: true });
      } catch {
        // Игнорируем вторичную ошибку уборки временного файла.
      }
    }
  }
}
