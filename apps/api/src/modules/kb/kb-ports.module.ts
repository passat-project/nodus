import { Module } from '@nestjs/common';

import { KB_VISIBILITY_READER } from '../../core/ports/kb-visibility.port.js';
import { KbAccessCoreModule } from './kb-access-core.module.js';
import { KbVisibilityProvider } from './kb-visibility.provider.js';

/**
 * Порт-модуль «Базы знаний» (ADR-0012, #1208): единственная разрешённая граница
 * импорта в другие модули (в частности, в `SearchModule` для pre-filter видимости).
 */
@Module({
  imports: [KbAccessCoreModule],
  providers: [
    KbVisibilityProvider,
    { provide: KB_VISIBILITY_READER, useExisting: KbVisibilityProvider },
  ],
  exports: [KB_VISIBILITY_READER],
})
export class KbPortsModule {}
