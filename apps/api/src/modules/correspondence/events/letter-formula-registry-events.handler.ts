import { Injectable } from '@nestjs/common';
import {
  REGISTRY_EVENTS,
  WORKFLOW_EVENTS,
  registryRowCreatedEventPayloadSchema,
  registryRowDeletedEventPayloadSchema,
  registryRowUpdatedEventPayloadSchema,
  type DomainEvent,
} from '@nodus/contracts';

import { AutomationContext } from '../../../core/automation/automation-context.js';
import { LetterFormulaRegistryRunner } from './letter-formula-registry.runner.js';

/** Новая строка реестра: пересчитывает письма с ВПР по этому реестру. */
@Injectable()
export class LetterFormulaRegistryCreatedHandler {
  static readonly eventType = REGISTRY_EVENTS.ROW_CREATED;
  constructor(private readonly runner: LetterFormulaRegistryRunner) {}

  async handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    const parsed = registryRowCreatedEventPayloadSchema.safeParse(event.payload);
    if (!parsed.success) return;
    if (typeof this.runner.enqueueOrRun === 'function') {
      await this.runner.enqueueOrRun(event);
      return;
    }
    await AutomationContext.runWithEventVia(event.payload, () =>
      this.runner.run(parsed.data.registryId, parsed.data.rowId, false, event.actorId ?? null),
    );
  }
}

/** Изменение строки реестра: пересчитывает письма с ВПР и ссылками на эту строку. */
@Injectable()
export class LetterFormulaRegistryUpdatedHandler {
  static readonly eventType = REGISTRY_EVENTS.ROW_UPDATED;
  constructor(private readonly runner: LetterFormulaRegistryRunner) {}

  async handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    const parsed = registryRowUpdatedEventPayloadSchema.safeParse(event.payload);
    if (!parsed.success) return;
    if (typeof this.runner.enqueueOrRun === 'function') {
      await this.runner.enqueueOrRun(event);
      return;
    }
    await AutomationContext.runWithEventVia(event.payload, () =>
      this.runner.run(parsed.data.registryId, parsed.data.rowId, true, event.actorId ?? null),
    );
  }
}

/** Удаление строки реестра: пересчитывает письма с ВПР и ссылками на удалённую строку. */
@Injectable()
export class LetterFormulaRegistryDeletedHandler {
  static readonly eventType = REGISTRY_EVENTS.ROW_DELETED;
  constructor(private readonly runner: LetterFormulaRegistryRunner) {}

  async handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    const parsed = registryRowDeletedEventPayloadSchema.safeParse(event.payload);
    if (!parsed.success) return;
    if (typeof this.runner.enqueueOrRun === 'function') {
      await this.runner.enqueueOrRun(event);
      return;
    }
    await AutomationContext.runWithEventVia(event.payload, () =>
      this.runner.run(parsed.data.registryId, parsed.data.rowId, true, event.actorId ?? null),
    );
  }
}

/** Смена прав доступа или архивация реестра: очищает материализованные формулы писем. */
@Injectable()
export class LetterFormulaRegistryMetaHandler {
  static readonly eventTypes = [REGISTRY_EVENTS.UPDATED, REGISTRY_EVENTS.ARCHIVED] as const;
  constructor(private readonly runner: LetterFormulaRegistryRunner) {}

  async handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    const registryId = event.payload.registryId;
    if (typeof registryId !== 'string') return;
    const fields = Array.isArray(event.payload.fields) ? event.payload.fields : [];
    const accessChanged =
      event.type === REGISTRY_EVENTS.ARCHIVED ||
      fields.includes('accessJson') ||
      fields.includes('archivedAt');
    if (!accessChanged) return;
    await this.runner.enqueueOrRun(event);
  }
}

/** Перевод типа задач в ограниченный доступ: пересчитывает зависимые формулы писем. */
@Injectable()
export class LetterFormulaTypeVisibilityHandler {
  static readonly eventType = WORKFLOW_EVENTS.TYPE_UPDATED;
  constructor(private readonly runner: LetterFormulaRegistryRunner) {}

  async handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    const fields = Array.isArray(event.payload.fields) ? event.payload.fields : [];
    const visChanged = fields.some(
      (f) => f === 'config.taskVisibility' || f === 'config.access' || f === 'taskVisibility',
    );
    if (!visChanged) return;
    await this.runner.enqueueOrRun(event);
  }
}
