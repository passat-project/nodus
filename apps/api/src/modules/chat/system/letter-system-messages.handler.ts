import { Inject, Injectable, Optional } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import {
  CORRESPONDENCE_EVENTS,
  ui,
  type DomainEvent,
  type LetterClosedUnregisteredPayload,
  type LetterParticipantsChangedPayload,
  type LetterPressReturnedPayload,
  type LetterPressSubmittedPayload,
  type LetterRegisteredPayload,
  type LetterSentPayload,
  type LetterStageChangedPayload,
  type LetterUpdatedPayload,
} from '@nodus/contracts';

import {
  USER_PROFILE_READER,
  type UserProfileReader,
} from '../../../core/ports/user-profile.port.js';
import type { CustomFieldRegistry } from '../../custom-fields/ports/custom-field-registry.port.js';
import { LetterChatService } from '../letter-chat/letter-chat.service.js';
import { buildLetterUpdatedFieldItems } from './letter-system-fields.helper.js';
import { resolveInlineUserNames } from './system-field-labels.helper.js';
import { SystemMessageService } from './system-message.service.js';

/**
 * Обработчик системных сообщений чата письма (`type = 'letter'`, #733):
 * регистрация (присвоен №), смена стадии без причины, отправка исходящего,
 * закрытие без регистрации, нажатие действия без смены статуса, сдача/возврат
 * отметок сбора (кроме `broadcast`), правка значимых полей и кастомных
 * атрибутов, ручное добавление/снятие участников и наблюдателей.
 */
@Injectable()
export class LetterSystemMessagesHandler {
  static readonly eventTypes = [
    CORRESPONDENCE_EVENTS.LETTER_REGISTERED,
    CORRESPONDENCE_EVENTS.LETTER_SENT,
    CORRESPONDENCE_EVENTS.LETTER_CLOSED_UNREGISTERED,
    CORRESPONDENCE_EVENTS.LETTER_STAGE_CHANGED,
    CORRESPONDENCE_EVENTS.LETTER_ACTION_PRESSED,
    CORRESPONDENCE_EVENTS.LETTER_PRESS_SUBMITTED,
    CORRESPONDENCE_EVENTS.LETTER_PRESS_RETURNED,
    CORRESPONDENCE_EVENTS.LETTER_UPDATED,
    CORRESPONDENCE_EVENTS.LETTER_PARTICIPANTS_CHANGED,
  ] as const;

  constructor(
    private readonly systemMessages: SystemMessageService,
    private readonly letterChat: LetterChatService,
    @Inject(USER_PROFILE_READER) private readonly userProfiles: UserProfileReader,
    @Optional() private readonly moduleRef?: ModuleRef,
    @Optional() private readonly registryOverride?: CustomFieldRegistry,
  ) {}

  async handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    const letterId = typeof event.payload.letterId === 'string' ? event.payload.letterId : null;
    if (!letterId) return;

    switch (event.type) {
      case CORRESPONDENCE_EVENTS.LETTER_REGISTERED:
        await this.onRegistered(letterId, event as DomainEvent<LetterRegisteredPayload>);
        return;
      case CORRESPONDENCE_EVENTS.LETTER_SENT:
        await this.onSent(letterId, event as DomainEvent<LetterSentPayload>);
        return;
      case CORRESPONDENCE_EVENTS.LETTER_CLOSED_UNREGISTERED:
        await this.onClosedUnregistered(
          letterId,
          event as DomainEvent<LetterClosedUnregisteredPayload>,
        );
        return;
      case CORRESPONDENCE_EVENTS.LETTER_STAGE_CHANGED:
        await this.onStageChanged(letterId, event as DomainEvent<LetterStageChangedPayload>);
        return;
      case CORRESPONDENCE_EVENTS.LETTER_ACTION_PRESSED:
        await this.onActionPressed(letterId, event);
        return;
      case CORRESPONDENCE_EVENTS.LETTER_PRESS_SUBMITTED:
        await this.onPressSubmitted(letterId, event as DomainEvent<LetterPressSubmittedPayload>);
        return;
      case CORRESPONDENCE_EVENTS.LETTER_PRESS_RETURNED:
        await this.onPressReturned(letterId, event as DomainEvent<LetterPressReturnedPayload>);
        return;
      case CORRESPONDENCE_EVENTS.LETTER_UPDATED:
        await this.onUpdated(letterId, event as DomainEvent<LetterUpdatedPayload>);
        return;
      case CORRESPONDENCE_EVENTS.LETTER_PARTICIPANTS_CHANGED:
        await this.onParticipantsChanged(
          letterId,
          event as DomainEvent<LetterParticipantsChangedPayload>,
        );
        return;
    }
  }

  private async onRegistered(
    letterId: string,
    event: DomainEvent<LetterRegisteredPayload>,
  ): Promise<void> {
    const conversationId = await this.letterChat.sync(letterId, event.actorId);
    if (!conversationId) return;
    await this.systemMessages.post({
      conversationId,
      eventId: event.id,
      actorId: event.actorId ?? event.payload.registrarId,
      block: {
        kind: 'system',
        event: 'letter_lifecycle',
        action: 'registered',
        regNumber: event.payload.regNumber,
      },
    });
  }

  private async onSent(letterId: string, event: DomainEvent<LetterSentPayload>): Promise<void> {
    const conversationId = await this.letterChat.sync(letterId, event.actorId);
    if (!conversationId) return;
    await this.systemMessages.post({
      conversationId,
      eventId: event.id,
      actorId: event.actorId ?? event.payload.authorId ?? null,
      block: {
        kind: 'system',
        event: 'letter_lifecycle',
        action: 'sent',
        ...(event.payload.regNumber ? { regNumber: event.payload.regNumber } : {}),
        ...(event.actorId ? {} : { systemActor: true }),
      },
    });
  }

  private async onClosedUnregistered(
    letterId: string,
    event: DomainEvent<LetterClosedUnregisteredPayload>,
  ): Promise<void> {
    const conversationId = await this.letterChat.sync(letterId, event.actorId);
    if (!conversationId) return;
    await this.systemMessages.post({
      conversationId,
      eventId: event.id,
      actorId: event.actorId,
      block: {
        kind: 'system',
        event: 'letter_lifecycle',
        action: 'closed_unregistered',
      },
    });
  }

  private async onStageChanged(
    letterId: string,
    event: DomainEvent<LetterStageChangedPayload>,
  ): Promise<void> {
    const p = event.payload;
    if (p.cause === 'migration') return;
    // Переходы с причиной уже пишет `LetterTransitionBlockService` как `letter_transition`.
    if (p.recordId && event.actorId && p.comment) return;
    // Переходы, для которых `LetterStageMover` в той же транзакции эмитит профильное
    // событие жизненного цикла (`LETTER_REGISTERED`, `LETTER_SENT`, `LETTER_CLOSED_UNREGISTERED`),
    // не дублируем второй системной строкой смены этапа (#733).
    if (
      p.toStageCode === 'registered' ||
      p.toStageCode === 'sent' ||
      p.toStageCode === 'not_registered'
    ) {
      return;
    }
    const conversationId = await this.letterChat.sync(letterId, event.actorId);
    if (!conversationId) return;
    const automatic = !event.actorId;
    await this.systemMessages.post({
      conversationId,
      eventId: event.id,
      actorId: event.actorId,
      block: {
        kind: 'system',
        event: 'stage_changed',
        entity: 'letter',
        ...(p.transitionName ? { transitionName: p.transitionName } : {}),
        ...(p.fromStageName ? { fromStageName: p.fromStageName } : {}),
        toStageName: p.toStageName,
        ...(automatic ? { automatic: true, systemActor: true } : {}),
      },
    });
  }

  private async onActionPressed(
    letterId: string,
    event: DomainEvent<Record<string, unknown>>,
  ): Promise<void> {
    if (!event.actorId) return;
    const actionName = typeof event.payload.actionName === 'string' ? event.payload.actionName : '';
    if (!actionName) return;
    const stageName =
      typeof event.payload.stageName === 'string' ? event.payload.stageName : undefined;
    const comment = typeof event.payload.comment === 'string' ? event.payload.comment : undefined;
    const conversationId = await this.letterChat.sync(letterId, event.actorId);
    if (!conversationId) return;
    await this.systemMessages.post({
      conversationId,
      eventId: event.id,
      actorId: event.actorId,
      block: {
        kind: 'system',
        event: 'action_pressed',
        entity: 'letter',
        actionName,
        ...(stageName ? { stageName } : {}),
        ...(comment ? { comment } : {}),
      },
    });
  }

  private async onPressSubmitted(
    letterId: string,
    event: DomainEvent<LetterPressSubmittedPayload>,
  ): Promise<void> {
    if (!event.actorId || event.payload.broadcast) return;
    const conversationId = await this.letterChat.sync(letterId, event.actorId);
    if (!conversationId) return;
    const text = event.payload.result.text.trim();
    await this.systemMessages.post({
      conversationId,
      eventId: event.id,
      actorId: event.actorId,
      block: {
        kind: 'system',
        event: 'letter_press',
        transitionName: event.payload.transitionName,
        pressState: 'submitted',
        ...(text ? { comment: text } : {}),
      },
    });
  }

  private async onPressReturned(
    letterId: string,
    event: DomainEvent<LetterPressReturnedPayload>,
  ): Promise<void> {
    if (!event.actorId || event.payload.broadcast) return;
    const conversationId = await this.letterChat.sync(letterId, event.actorId);
    if (!conversationId) return;
    await this.systemMessages.post({
      conversationId,
      eventId: event.id,
      actorId: event.actorId,
      block: {
        kind: 'system',
        event: 'letter_press',
        transitionName: event.payload.transitionName,
        pressState: 'returned',
        lockReason: event.payload.reason,
      },
    });
  }

  private async onUpdated(
    letterId: string,
    event: DomainEvent<LetterUpdatedPayload>,
  ): Promise<void> {
    if (!event.actorId) return;
    const items = await buildLetterUpdatedFieldItems(event.payload.changes, {
      moduleRef: this.moduleRef,
      registry: this.registryOverride,
    });
    if (items.length === 0) return;
    const conversationId = await this.letterChat.sync(letterId, event.actorId);
    if (!conversationId) return;
    await this.systemMessages.post({
      conversationId,
      eventId: event.id,
      actorId: event.actorId,
      block: {
        kind: 'system',
        event: 'fields_changed',
        entity: 'letter',
        items: items.slice(0, 12),
      },
    });
  }

  private async onParticipantsChanged(
    letterId: string,
    event: DomainEvent<LetterParticipantsChangedPayload>,
  ): Promise<void> {
    const p = event.payload;
    // Автоматические роли (`task`, `round`) не шумят в ленте письма.
    if (!event.actorId || (p.role !== 'participant' && p.role !== 'observer')) return;
    const roleLabel =
      p.role === 'observer'
        ? ui.chat.systemMessage.roleLabels.observer
        : ui.chat.systemMessage.roleLabels.participant;
    const added = Array.isArray(p.added) ? p.added : [];
    const removed = Array.isArray(p.removed) ? p.removed : [];
    const groups: Array<{
      suffix: string;
      action: 'added' | 'removed';
      ids: string[];
      role?: string;
    }> = [
      ...(added.length > 0
        ? [{ suffix: 'add', action: 'added' as const, ids: added, role: roleLabel }]
        : []),
      ...(removed.length > 0 ? [{ suffix: 'rem', action: 'removed' as const, ids: removed }] : []),
    ];
    if (groups.length === 0) return;
    const conversationId = await this.letterChat.sync(letterId, event.actorId);
    if (!conversationId) return;
    for (const g of groups) {
      const { userNames, extraCount } = await resolveInlineUserNames(this.userProfiles, g.ids);
      if (userNames.length === 0) continue;
      await this.systemMessages.post({
        conversationId,
        eventId: event.id,
        suffix: g.suffix,
        actorId: event.actorId,
        block: {
          kind: 'system',
          event: 'participants_changed',
          entity: 'letter',
          action: g.action,
          userNames,
          ...(extraCount ? { extraCount } : {}),
          ...(g.role ? { roleLabel: g.role } : {}),
        },
      });
    }
  }
}
