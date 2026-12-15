import { Module } from '@nestjs/common';

import { PORTAL_SETTINGS_STORE } from '../../core/ports/portal-settings.port.js';
import { PortalSettingsRepository } from './portal-settings.repository.js';

/**
 * Порт-модуль `portal-settings` (ADR-0012, #1485): экспортирует только
 * `PORTAL_SETTINGS_STORE` без HTTP-контроллера, чтобы другие модули
 * (например, `absences`) могли хранить свои настройки в `portal_settings`
 * без прямого импорта чужих таблиц (I3/I6).
 */
@Module({
  providers: [
    PortalSettingsRepository,
    { provide: PORTAL_SETTINGS_STORE, useExisting: PortalSettingsRepository },
  ],
  exports: [PORTAL_SETTINGS_STORE],
})
export class PortalSettingsPortsModule {}
