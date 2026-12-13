import { Module } from '@nestjs/common';

import { CALENDAR_PRIVACY_READER } from './ports/calendar-privacy-reader.port.js';
import { CalendarPrivacyReaderProvider } from './ports/calendar-privacy-reader.provider.js';
import { RESOURCE_TYPE_READER } from './ports/resource-type-reader.port.js';
import { ResourceTypeReaderProvider } from './ports/resource-type-reader.provider.js';
import { ResourceTypesRepository } from './resource-types/resource-types.repository.js';

/**
 * Экспортный модуль портов `calendar` для чужих модулей (ADR-0012, #470, #471).
 * Предоставляет `RESOURCE_TYPE_READER` (`CustomFieldsModule`) и `CALENDAR_PRIVACY_READER`
 * (`NotificationsModule` / `WebPushPrivacyService`) без циклических зависимостей DI.
 */
@Module({
  providers: [
    ResourceTypesRepository,
    ResourceTypeReaderProvider,
    { provide: RESOURCE_TYPE_READER, useExisting: ResourceTypeReaderProvider },
    CalendarPrivacyReaderProvider,
    { provide: CALENDAR_PRIVACY_READER, useExisting: CalendarPrivacyReaderProvider },
  ],
  exports: [RESOURCE_TYPE_READER, CALENDAR_PRIVACY_READER, ResourceTypesRepository],
})
export class CalendarPortsModule {}
