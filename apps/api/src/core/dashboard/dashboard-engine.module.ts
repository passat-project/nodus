import { Global, Module } from '@nestjs/common';
import { DiscoveryModule } from '@nestjs/core';

import { DashboardSourceRegistry } from '../ports/dashboard-source.registry.js';
import { DashboardExportXlsxService } from './dashboard-export-xlsx.service.js';
import { DashboardQueryEngineService } from './dashboard-query-engine.service.js';

/**
 * Глобальный модуль общего BI-движка (`DashboardSourceRegistry`, `DashboardQueryEngineService`,
 * `DashboardExportXlsxService`, #1201, #1466): позволяет `HomeModule` и `ReportsModule`
 * разделять один кэш, singleflight, реестр провайдеров и `.xlsx`-экспорт без
 * межмодульных импортов (I3/I6).
 */
@Global()
@Module({
  imports: [DiscoveryModule],
  providers: [DashboardSourceRegistry, DashboardQueryEngineService, DashboardExportXlsxService],
  exports: [DashboardSourceRegistry, DashboardQueryEngineService, DashboardExportXlsxService],
})
export class DashboardEngineModule {}
