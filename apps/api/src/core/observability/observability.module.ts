import { Module } from '@nestjs/common';

import { EventLoopMonitorService } from './event-loop-monitor.service.js';
import { RumController } from './rum.controller.js';

/**
 * Модуль лёгкой self-hosted наблюдаемости (#1432, I11):
 * - мониторинг задержки цикла событий Node.js (`EventLoopMonitorService`);
 * - приёмник клиентских метрик Web Vitals (`POST /api/v1/observability/rum`).
 */
@Module({
  controllers: [RumController],
  providers: [EventLoopMonitorService],
  exports: [EventLoopMonitorService],
})
export class ObservabilityModule {}
