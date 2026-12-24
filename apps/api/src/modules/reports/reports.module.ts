import { Module, forwardRef } from '@nestjs/common';

import { ProjectsPortsModule } from '../projects/projects-ports.module.js';
import { ReportFoldersController } from './report-folders.controller.js';
import { ReportFoldersService } from './report-folders.service.js';
import { ReportsCatalogSeeder } from './reports-catalog.seeder.js';
import { ReportsController } from './reports.controller.js';
import { ReportsMediaService } from './reports-media.service.js';
import { ReportsPersonalSeederService } from './reports-personal-seeder.service.js';
import { ReportsPortsModule } from './reports-ports.module.js';
import { ReportsQueryController } from './reports-query.controller.js';
import { ReportsQueryService } from './reports-query.service.js';
import { ReportsService } from './reports.service.js';
import { ReportsStorageUsageContributor } from './storage-usage.provider.js';

/**
 * Модуль корпоративной BI-платформы «Отчёты» (#1466, эпик #40, ADR-0058):
 * дерево папок и отчётов, шаблоны проектов/портфелей, шаринг (ACL),
 * конструктор BI, Drill-down, серверная выгрузка `.xlsx` и медиа-виджеты.
 */
@Module({
  imports: [ReportsPortsModule, forwardRef(() => ProjectsPortsModule)],
  controllers: [ReportFoldersController, ReportsQueryController, ReportsController],
  providers: [
    ReportFoldersService,
    ReportsMediaService,
    ReportsQueryService,
    ReportsService,
    ReportsCatalogSeeder,
    ReportsPersonalSeederService,
    // Контрибьютор принадлежности медиа-файлов отчётов и Главной для «Хранилища» (#1238, #1466).
    ReportsStorageUsageContributor,
  ],
  exports: [ReportsPortsModule],
})
export class ReportsModule {}
