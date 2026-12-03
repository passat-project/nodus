import { Global, Module } from '@nestjs/common';

import { KbAccessCoreModule } from './kb-access-core.module.js';
import { KbFileAccessContributor } from './kb-file-access.provider.js';

/**
 * Глобальный мост прав `kb → files` (#1208, ADR-0013): регистрирует `KbFileAccessContributor`
 * для `FileAccessRegistry` через DiscoveryService. Самодостаточен (использует только
 * `KbAccessCoreModule`, без импорта `KbModule`).
 */
@Global()
@Module({
  imports: [KbAccessCoreModule],
  providers: [KbFileAccessContributor],
  exports: [KbFileAccessContributor],
})
export class KbFileAccessModule {}
