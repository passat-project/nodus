import { Body, Controller, Get, Param, Post, Req } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  projectNodeConversationResultSchema,
  sendMessageBodySchema,
  sendProjectNodeMessageResultSchema,
  type AuthUser,
  type ProjectNodeConversationResult,
  type SendMessageBody,
  type SendProjectNodeMessageResult,
} from '@nodus/contracts';

import { Audit } from '../../../core/decorators/audit.decorator.js';
import { GetUser } from '../../../core/decorators/get-user.decorator.js';
import { RequireFeature } from '../../../core/decorators/require-feature.decorator.js';
import { ApiErrors } from '../../../core/openapi/api-errors.decorator.js';
import { ApiIdempotencyKey } from '../../../core/openapi/api-idempotency.decorator.js';
import { ZodValidationPipe } from '../../../core/pipes/zod-validation.pipe.js';
import { readIdempotencyKey } from '../idempotency-key.js';
import { ProjectNodeChatService } from './project-node-chat.service.js';

const uuidSchema = z.uuid();

/**
 * Ленивый чат папки проекта (`/api/v1/chat/conversations/by-project/:projectId/nodes/:nodeId`, #456):
 * `GET` отдаёт беседу или `null` без создания пустой строки, `POST /messages`
 * атомарно создаёт беседу и отправляет первое сообщение.
 */
@ApiTags('chat')
@ApiBearerAuth()
@RequireFeature('chat')
@Controller('chat/conversations/by-project/:projectId/nodes/:nodeId')
export class ProjectNodeChatController {
  constructor(private readonly nodeChat: ProjectNodeChatService) {}

  @Get()
  @ApiOperation({ summary: 'Чат папки проекта (conversation: null, если сообщений ещё не было)' })
  @ApiOkResponse({ standardSchema: projectNodeConversationResultSchema })
  @ApiErrors(400, 401, 404)
  get(
    @GetUser() user: AuthUser,
    @Param('projectId', new ZodValidationPipe(uuidSchema)) projectId: string,
    @Param('nodeId', new ZodValidationPipe(uuidSchema)) nodeId: string,
  ): Promise<ProjectNodeConversationResult> {
    return this.nodeChat.getForUser(projectId, nodeId, user);
  }

  @Post('messages')
  @Audit({ action: 'chat.project_node_first_message', entity: 'conversation' })
  @ApiOperation({ summary: 'Атомарно создать чат папки и отправить первое сообщение' })
  @ApiCreatedResponse({ standardSchema: sendProjectNodeMessageResultSchema })
  @ApiErrors(400, 401, 403, 404)
  @ApiIdempotencyKey()
  sendFirst(
    @GetUser() user: AuthUser,
    @Param('projectId', new ZodValidationPipe(uuidSchema)) projectId: string,
    @Param('nodeId', new ZodValidationPipe(uuidSchema)) nodeId: string,
    @Body({
      schema: sendMessageBodySchema,
      pipes: [new ZodValidationPipe(sendMessageBodySchema)],
    })
    dto: SendMessageBody,
    @Req() request: FastifyRequest,
  ): Promise<SendProjectNodeMessageResult> {
    return this.nodeChat.sendFirstMessage(
      projectId,
      nodeId,
      user,
      dto,
      readIdempotencyKey(request),
    );
  }
}
