import { Injectable } from '@nestjs/common';
import { readFile, stat, statfs } from 'node:fs/promises';
import {
  storageBackupStatsSchema,
  storageDiskHealthSchema,
  type StorageBackupStats,
  type StorageDatabaseStats,
  type StorageDbGroup,
  type StorageDbGroupKey,
  type StorageDiskHealth,
  type StorageDiskStats,
} from '@nodus/contracts';

import { StorageIndexRepository } from './storage-index.repository.js';

/** Максимальный размер read-only JSON-снимка состояния дисков (защита от аномальных файлов). */
const MAX_DISK_HEALTH_FILE_BYTES = 256 * 1024;

/** Группировка имён таблиц PostgreSQL в 6 понятных администратору разделов (#1238). */
export function classifyDatabaseTable(tableName: string): StorageDbGroupKey {
  if (tableName.startsWith('search_')) return 'search';
  if (tableName === 'file_text_pages' || tableName === 'file_text_extracts') return 'ocr';
  if (
    tableName.startsWith('message') ||
    tableName.startsWith('conversation') ||
    tableName.startsWith('chat_') ||
    tableName.startsWith('link_preview') ||
    tableName.startsWith('sticker') ||
    tableName.startsWith('favorite') ||
    tableName.startsWith('poll')
  ) {
    return 'chat';
  }
  if (
    tableName.startsWith('task') ||
    tableName.startsWith('project') ||
    tableName.startsWith('workflow') ||
    tableName.startsWith('registry') ||
    tableName.startsWith('folder') ||
    tableName.startsWith('time_')
  ) {
    return 'tasks_projects';
  }
  if (
    tableName.startsWith('letter') ||
    tableName.startsWith('mail_') ||
    tableName.startsWith('kb_')
  ) {
    return 'correspondence';
  }
  return 'system';
}

/**
 * Чтение системных метрик хранилища для вкладки «Настройки портала → Хранилище» (#1238, #1609):
 * диск сервера (`fs.statfs`), состояние физических накопителей (`disks-health.json`),
 * вес БД PostgreSQL по 6 группам и статус бэкапа (`status.json`).
 * Все внешние чтения fail-soft — не приводят к 500.
 */
@Injectable()
export class StorageSystemMetricsService {
  constructor(private readonly repo: StorageIndexRepository) {}

  async readDiskStats(): Promise<StorageDiskStats> {
    const configuredPath = process.env.STORAGE_DISK_PATH?.trim() ?? '';
    const statPath = configuredPath || process.cwd();
    try {
      const stats = await statfs(statPath);
      const bsize = Number(stats.bsize);
      const totalBytes = Math.max(0, Number(stats.blocks) * bsize);
      const freeBytes = Math.max(0, Number(stats.bavail) * bsize);
      const usedBytes = Math.max(0, totalBytes - freeBytes);
      const usedPercent = totalBytes > 0 ? Number(((usedBytes / totalBytes) * 100).toFixed(1)) : 0;
      return {
        available: totalBytes > 0,
        totalBytes,
        usedBytes,
        freeBytes,
        usedPercent,
        // Не раскрываем `process.cwd()` контейнера/хоста, если путь не задан явно.
        mountPath: configuredPath,
      };
    } catch {
      return {
        available: false,
        totalBytes: 0,
        usedBytes: 0,
        freeBytes: 0,
        usedPercent: 0,
        mountPath: '',
      };
    }
  }

  async readDatabaseStats(): Promise<StorageDatabaseStats> {
    const { totalBytes, tables } = await this.repo.readPgTableSizes();
    const agg = new Map<StorageDbGroupKey, { bytes: number; tablesCount: number }>();
    for (const row of tables) {
      const key = classifyDatabaseTable(row.relname);
      const entry = agg.get(key) ?? { bytes: 0, tablesCount: 0 };
      entry.bytes += row.bytes;
      entry.tablesCount += 1;
      agg.set(key, entry);
    }

    const base = totalBytes > 0 ? totalBytes : 1;
    const groups: StorageDbGroup[] = [...agg.entries()]
      .map(([key, val]) => ({
        key,
        bytes: val.bytes,
        sharePercent: Number(((val.bytes / base) * 100).toFixed(1)),
        tablesCount: val.tablesCount,
      }))
      .sort((a, b) => b.bytes - a.bytes);

    return { totalBytes, groups };
  }

  /**
   * Чтение read-only JSON-снимка S.M.A.R.T. физических накопителей хоста (#1609).
   * Файл генерируется внешним systemd-таймером (`scripts/prod-disks-health.mjs`),
   * поэтому контейнеру `nodus_api` не требуются привилегии или доступ к `/dev/*`.
   */
  async readDiskHealth(): Promise<StorageDiskHealth | null> {
    const healthPath = process.env.STORAGE_DISKS_HEALTH_PATH?.trim();
    if (!healthPath) return null;
    try {
      const info = await stat(healthPath);
      if (!info.isFile() || info.size > MAX_DISK_HEALTH_FILE_BYTES) return null;
      const raw = await readFile(healthPath, 'utf8');
      const parsed = storageDiskHealthSchema.safeParse(JSON.parse(raw));
      return parsed.success ? parsed.data : null;
    } catch {
      return null;
    }
  }

  async readBackupStatus(): Promise<StorageBackupStats | null> {
    const statusPath = process.env.STORAGE_BACKUP_STATUS_PATH?.trim();
    if (!statusPath) return null;
    try {
      const raw = await readFile(statusPath, 'utf8');
      const parsed = storageBackupStatsSchema.safeParse(JSON.parse(raw));
      return parsed.success ? parsed.data : null;
    } catch {
      return null;
    }
  }
}
