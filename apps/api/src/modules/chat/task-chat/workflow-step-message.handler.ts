import { Injectable } from '@nestjs/common';
import { WORKFLOW_EVENTS, type DomainEvent } from '@nodus/contracts';

import { WorkflowStepMessageService } from './workflow-step-message.service.js';

/**
 * Слушатель `workflow.step_message` (#634): сообщение шага «Написать в чат» —
 * блок в чат записи или канал проекта. Идемпотентен по id события
 * (`client_message_id`); регистрируется диспетчером по static eventType, как
 * остальные обработчики (I3: chat узнаёт о шагах событиями).
 */
@Injectable()
export class WorkflowStepMessageHandler {
  static readonly eventType = WORKFLOW_EVENTS.STEP_MESSAGE;

  constructor(private readonly messages: WorkflowStepMessageService) {}

  handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    return this.messages.post(event);
  }
}
