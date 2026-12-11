import type { PinoLogger } from 'nestjs-pino';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { EventLoopMonitorService } from './event-loop-monitor.service.js';

describe('EventLoopMonitorService', () => {
  const services: EventLoopMonitorService[] = [];

  afterEach(() => {
    for (const s of services) s.stop();
    services.length = 0;
  });

  function createService() {
    const logger = {
      setContext: vi.fn(),
      warn: vi.fn(),
    } as unknown as PinoLogger;
    const service = new EventLoopMonitorService(logger);
    services.push(service);
    return { service, logger };
  }

  it('собирает снимок event loop и логирует warning при превышении порога', async () => {
    const { service, logger } = createService();
    service.start({ sampleIntervalMs: 60_000, warnP99Ms: 0, warnMaxMs: 0 });

    await new Promise((resolve) => setTimeout(resolve, 30));
    const snapshot = service.collectSample(60_000, 0, 0);

    expect(snapshot).not.toBeNull();
    expect(service.getSnapshot()).toEqual(snapshot);
    expect(snapshot!.p95Ms).toBeGreaterThanOrEqual(0);
    expect(snapshot!.p99Ms).toBeGreaterThanOrEqual(0);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'event_loop_lag' }),
      expect.any(String),
    );
  });

  it('не шумит warning при нормальной задержке ниже порогов', async () => {
    const { service, logger } = createService();
    service.start({ sampleIntervalMs: 60_000, warnP99Ms: 50_000, warnMaxMs: 50_000 });

    await new Promise((resolve) => setTimeout(resolve, 25));
    const snapshot = service.collectSample(60_000, 50_000, 50_000);

    expect(snapshot).not.toBeNull();
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('возвращает null до старта и после остановки', () => {
    const { service } = createService();
    expect(service.collectSample()).toBeNull();
    service.start({ sampleIntervalMs: 60_000 });
    service.stop();
    expect(service.collectSample()).toBeNull();
  });
});
