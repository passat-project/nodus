import { Inject, Injectable } from '@nestjs/common';
import {
  ABSENCE_EVENTS,
  Permission,
  mergeAbsenceSettings,
  type AbsenceSettings,
  type AuthUser,
  type UpdateAbsenceSettingsBody,
} from '@nodus/contracts';

import {
  TransactionRunner,
  type TransactionClient,
} from '../../core/database/transaction-runner.js';
import { DomainException } from '../../core/errors/domain-exception.js';
import { EventBus } from '../../core/events/event-bus.js';
import {
  PORTAL_SETTINGS_STORE,
  type PortalSettingsStore,
} from '../../core/ports/portal-settings.port.js';

/** Ключ настроек согласования и напоминаний модуля «Отсутствия» в `portal_settings`. */
export const ABSENCE_SETTINGS_KEY = 'absences.settings';

/**
 * Чтение и обновление настроек согласования и порогов напоминаний (#1485):
 * читают все сотрудники (через `GET /absences/settings` и сервисы модуля),
 * изменяют — только держатели `absence.manage` или `absence.approve` (I8).
 */
@Injectable()
export class AbsencesSettingsService {
  constructor(
    @Inject(PORTAL_SETTINGS_STORE) private readonly store: PortalSettingsStore,
    private readonly txRunner: TransactionRunner,
    private readonly eventBus: EventBus,
  ) {}

  /** Текущие настройки с безопасным слиянием со стартовыми умолчаниями ТК РБ. */
  async get(tx?: TransactionClient): Promise<AbsenceSettings> {
    const row = await this.store.get(ABSENCE_SETTINGS_KEY, tx);
    return mergeAbsenceSettings(row?.value, row?.updatedAt.toISOString() ?? null);
  }

  /** Частичное или полное обновление правил по типам и флага напоминаний сотруднику. */
  async update(dto: UpdateAbsenceSettingsBody, actor: AuthUser): Promise<AbsenceSettings> {
    const canManage =
      actor.permissions.includes(Permission.ABSENCE_MANAGE) ||
      actor.permissions.includes(Permission.ABSENCE_APPROVE);
    if (!canManage) {
      throw DomainException.forbidden('Cannot manage absence settings');
    }

    return this.txRunner.run(async (tx) => {
      // Сериализуем RMW-обновление JSONB-строки настроек, чтобы параллельные PATCH не теряли правки.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('nodus:absences:settings'))`;
      const current = await this.get(tx);
      const rules = { ...current.rules };
      if (dto.rules) {
        for (const [key, value] of Object.entries(dto.rules)) {
          if (value !== undefined) {
            rules[key as keyof typeof rules] = value;
          }
        }
      }
      const notifyEmployee = dto.notifyEmployee ?? current.notifyEmployee;
      const saved = await this.store.put(ABSENCE_SETTINGS_KEY, { rules, notifyEmployee }, tx);
      const updatedAt = saved.updatedAt.toISOString();

      await this.eventBus.emit(
        tx,
        ABSENCE_EVENTS.SETTINGS_UPDATED,
        { updatedAt },
        {
          actorId: actor.id,
          aggregateType: 'absence_settings',
        },
      );

      return { rules, notifyEmployee, updatedAt };
    });
  }
}
