import { Module } from '@nestjs/common';
import { DiscoveryModule } from '@nestjs/core';

import { DatabaseModule } from '../../core/database/database.module.js';
import { DashboardSourceRegistry } from '../../core/ports/dashboard-source.registry.js';
import { HomeController } from './home.controller.js';
import { HomeWidgetCacheInvalidatorHandler } from './events/home-widget-cache-invalidator.handler.js';
import { HomeDashboardRepository } from './home-dashboard.repository.js';
import { HomeDashboardService } from './home-dashboard.service.js';
import { HomeRepository } from './home.repository.js';
import { HomeService } from './home.service.js';

/**
 * Модуль Главной (#100, #1201, ADR-0058): корпоративный сайт-дашборд и
 * BI-конструктор виджетов. Ядровой (не отключается флагом, I10); данные
 * доменных модулей получает через `DashboardSourceRegistry` (`DiscoveryService`)
 * без прямых межмодульных импортов (I3/I6).
 */
@Module({
  imports: [DatabaseModule, DiscoveryModule],
  controllers: [HomeController],
  providers: [
    DashboardSourceRegistry,
    HomeService,
    HomeRepository,
    HomeDashboardRepository,
    HomeDashboardService,
    HomeWidgetCacheInvalidatorHandler,
  ],
})
export class HomeModule {}
