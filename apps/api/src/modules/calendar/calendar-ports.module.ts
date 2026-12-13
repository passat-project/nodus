import { Module } from '@nestjs/common';

import { RESOURCE_TYPE_READER } from './ports/resource-type-reader.port.js';
import { ResourceTypeReaderProvider } from './ports/resource-type-reader.provider.js';
import { ResourceTypesRepository } from './resource-types/resource-types.repository.js';

/**
 * Экспортный модуль портов `calendar` для чужих модулей (ADR-0012, #470).
 * Предоставляет `RESOURCE_TYPE_READER` в `CustomFieldsModule` / `CustomFieldsPortsModule`
 * через `forwardRef` без циклических зависимостей DI.
 */
@Module({
  providers: [
    ResourceTypesRepository,
    ResourceTypeReaderProvider,
    { provide: RESOURCE_TYPE_READER, useExisting: ResourceTypeReaderProvider },
  ],
  exports: [RESOURCE_TYPE_READER, ResourceTypesRepository],
})
export class CalendarPortsModule {}
