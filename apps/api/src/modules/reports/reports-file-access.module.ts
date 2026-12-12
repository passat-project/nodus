import { Global, Module } from '@nestjs/common';

import { ReportsFileAccessContributor } from './reports-file-access.provider.js';
import { ReportsPortsModule } from './reports-ports.module.js';

/**
 * Глобальный мост прав `reports → files` (#1466, ADR-0013): регистрирует
 * `ReportsFileAccessContributor` в `FileAccessRegistry` через DiscoveryService.
 */
@Global()
@Module({
  imports: [ReportsPortsModule],
  providers: [ReportsFileAccessContributor],
  exports: [ReportsFileAccessContributor],
})
export class ReportsFileAccessModule {}
