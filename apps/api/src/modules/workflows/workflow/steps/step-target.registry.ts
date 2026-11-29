import { Injectable, type OnApplicationBootstrap } from '@nestjs/common';
import { DiscoveryService } from '@nestjs/core';

import type {
  StepRecordKind,
  WorkflowStepTarget,
} from '../../../../core/ports/workflow-step-target.port.js';

/** Провайдер цели шагов: вид записи — статический маркер. */
interface WorkflowStepTargetClass {
  readonly stepRecordKind: StepRecordKind;
}

/**
 * Реестр целей шагов (#634): при bootstrap собирает реализации порта
 * `WorkflowStepTarget` модулей-владельцев по `static readonly stepRecordKind`
 * (тот же приём, что реестр адаптеров движка). Две реализации одного вида —
 * ошибка сборки графа.
 */
@Injectable()
export class WorkflowStepTargetRegistry implements OnApplicationBootstrap {
  private readonly targets = new Map<StepRecordKind, WorkflowStepTarget>();

  constructor(private readonly discovery: DiscoveryService) {}

  onApplicationBootstrap(): void {
    for (const wrapper of this.discovery.getProviders()) {
      const instance = wrapper.instance as Partial<WorkflowStepTarget> | null;
      const kind = (instance?.constructor as WorkflowStepTargetClass | undefined)?.stepRecordKind;
      if (!kind || typeof instance?.writeFields !== 'function') continue;
      if (this.targets.has(kind)) {
        throw new Error(`Workflow step target for "${kind}" is already registered`);
      }
      this.targets.set(kind, instance as WorkflowStepTarget);
    }
  }

  /** Цель вида записи; нет реализации — null (шаг отвечает отказом). */
  find(kind: string): WorkflowStepTarget | null {
    return this.targets.get(kind as StepRecordKind) ?? null;
  }
}
