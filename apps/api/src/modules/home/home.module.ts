import { Module } from '@nestjs/common';

import { DatabaseModule } from '../../core/database/database.module.js';
import { HomeController } from './home.controller.js';
import { HomeWidgetCacheInvalidatorHandler } from './events/home-widget-cache-invalidator.handler.js';
import { ReportFilesPurgedHandler } from './events/report-files-purged.handler.js';
import { HomeDashboardRepository } from './home-dashboard.repository.js';
import { HomeDashboardService } from './home-dashboard.service.js';
import { HomeMediaFileAccessContributor } from './home-media-file-access.provider.js';
import { HomeMediaMaintenanceRepository } from './home-media-maintenance.repository.js';
import { HomeMediaOrphanSweeperJob } from './home-media-orphan-sweeper.job.js';
import { HomeRepository } from './home.repository.js';
import { HomeService } from './home.service.js';

/**
 * Модуль Главной (#100, #1201, #1466, ADR-0058): корпоративный сайт-дашборд и
 * BI-конструктор виджетов. Ядровой (не отключается флагом, I10); использует
 * глобальный `DashboardEngineModule` и собственный `HomeMediaFileAccessContributor`
 * для независимой работы медиа на Главной при выключенном `reports` (C10).
 */
@Module({
  imports: [DatabaseModule],
  controllers: [HomeController],
  providers: [
    HomeService,
    HomeRepository,
    HomeDashboardRepository,
    HomeDashboardService,
    HomeMediaFileAccessContributor,
    HomeMediaMaintenanceRepository,
    ReportFilesPurgedHandler,
    HomeMediaOrphanSweeperJob,
    HomeWidgetCacheInvalidatorHandler,
  ],
})
export class HomeModule {}
