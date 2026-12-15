import type { InjectionToken } from '@nestjs/common';

import type { TransactionClient } from '../database/transaction-runner.js';

/**
 * Порт доступа к ключ-значение хранилищу `portal_settings` (ADR-0012, #1485):
 * позволяет доменным модулям читать и сохранять свои ключи настроек без прямого
 * импорта таблиц модуля `portal-settings` (I3/I6).
 */
export interface PortalSettingsStore {
  /** Прочитать сырое JSONB-значение по ключу или `null`, если записи ещё нет. */
  get(key: string, tx?: TransactionClient): Promise<{ value: unknown; updatedAt: Date } | null>;
  /** Атомарно сохранить JSONB-значение по ключу (внутри переданной транзакции при наличии `tx`). */
  put(
    key: string,
    value: Record<string, unknown>,
    tx?: TransactionClient,
  ): Promise<{ value: unknown; updatedAt: Date }>;
}

/** Токен внедрения порта хранилища `portal_settings`. */
export const PORTAL_SETTINGS_STORE: InjectionToken = 'PORTAL_SETTINGS_STORE';
