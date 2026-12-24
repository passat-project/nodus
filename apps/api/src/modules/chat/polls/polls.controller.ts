import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Req,
  Res,
  StreamableFile,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiProduces, ApiTags } from '@nestjs/swagger';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  messageSchema,
  pollEditBodySchema,
  pollOptionAddSchema,
  pollVoteBodySchema,
  pollVotersResultSchema,
  type ChatMessage,
  type PollEditBody,
  type PollOptionAddBody,
  type PollVoteBody,
  type PollVotersResult,
} from '@nodus/contracts';

import { AUDIT_SKIP_KEY, Audit } from '../../../core/decorators/audit.decorator.js';
import { GetUser } from '../../../core/decorators/get-user.decorator.js';
import { RequireFeature } from '../../../core/decorators/require-feature.decorator.js';
import { ApiErrors } from '../../../core/openapi/api-errors.decorator.js';
import { ApiIdempotencyKey } from '../../../core/openapi/api-idempotency.decorator.js';
import { ZodValidationPipe } from '../../../core/pipes/zod-validation.pipe.js';
import { MessageDtoMapper } from '../messages/message-dto.mapper.js';
import { PollOptionsService } from './poll-options.service.js';
import { PollsService } from './polls.service.js';

const uuidSchema = z.uuid();

/**
 * Опросы в чатах (#1121): голосование, закрытие, правка до первого голоса,
 * список голосующих и Excel-выгрузка. Создание опроса — общий путь отправки
 * сообщения (`POST /chat/conversations/:id/messages` с полем `poll`).
 */
@ApiTags('chat')
@ApiBearerAuth()
@RequireFeature('chat')
@Controller('chat/conversations/:id')
export class PollsController {
  constructor(
    private readonly polls: PollsService,
    private readonly pollOptions: PollOptionsService,
    private readonly mapper: MessageDtoMapper,
  ) {}

  @Post('messages/:messageId/poll/vote')
  @HttpCode(200)
  @Audit({ action: 'chat.poll_vote', entity: 'message' })
  @ApiOperation({ summary: 'Проголосовать в опросе (итоговый набор вариантов)' })
  @ApiOkResponse({ standardSchema: messageSchema })
  @ApiErrors(400, 401, 403, 404, 409)
  @ApiIdempotencyKey()
  async vote(
    @GetUser() user: { id: string; permissions: readonly string[] },
    @Param('id', new ZodValidationPipe(uuidSchema)) conversationId: string,
    @Param('messageId', new ZodValidationPipe(uuidSchema)) messageId: string,
    @Body({
      schema: pollVoteBodySchema,
      pipes: [new ZodValidationPipe(pollVoteBodySchema)],
    })
    dto: PollVoteBody,
  ): Promise<ChatMessage> {
    const result = await this.polls.vote(user, conversationId, messageId, dto);
    return this.mapper.toDto(result.message, { viewerId: user.id, members: result.members });
  }

  @Delete('messages/:messageId/poll/vote')
  @HttpCode(200)
  @Audit({ action: 'chat.poll_vote_withdraw', entity: 'message' })
  @ApiOperation({ summary: 'Отменить свой голос в опросе' })
  @ApiOkResponse({ standardSchema: messageSchema })
  @ApiErrors(401, 403, 404, 409)
  @ApiIdempotencyKey()
  async withdrawVote(
    @GetUser() user: { id: string; permissions: readonly string[] },
    @Param('id', new ZodValidationPipe(uuidSchema)) conversationId: string,
    @Param('messageId', new ZodValidationPipe(uuidSchema)) messageId: string,
    @Req() request: FastifyRequest,
  ): Promise<ChatMessage> {
    const result = await this.polls.withdrawVote(user, conversationId, messageId);
    if (result.noop) {
      (request as FastifyRequest & { [AUDIT_SKIP_KEY]?: boolean })[AUDIT_SKIP_KEY] = true;
    }
    return this.mapper.toDto(result.message, { viewerId: user.id, members: result.members });
  }

  @Post('messages/:messageId/poll/close')
  @HttpCode(200)
  @Audit({ action: 'chat.poll_close', entity: 'message' })
  @ApiOperation({ summary: 'Завершить опрос досрочно (автор или админ чата)' })
  @ApiOkResponse({ standardSchema: messageSchema })
  @ApiErrors(401, 403, 404, 409)
  @ApiIdempotencyKey()
  async close(
    @GetUser() user: { id: string; permissions: readonly string[] },
    @Param('id', new ZodValidationPipe(uuidSchema)) conversationId: string,
    @Param('messageId', new ZodValidationPipe(uuidSchema)) messageId: string,
    @Req() request: FastifyRequest,
  ): Promise<ChatMessage> {
    const result = await this.polls.close(user, conversationId, messageId);
    if (result.noop) {
      (request as FastifyRequest & { [AUDIT_SKIP_KEY]?: boolean })[AUDIT_SKIP_KEY] = true;
    }
    return this.mapper.toDto(result.message, { viewerId: user.id, members: result.members });
  }

  @Patch('messages/:messageId/poll')
  @Audit({ action: 'chat.poll_edit', entity: 'message' })
  @ApiOperation({ summary: 'Изменить опрос до первого голоса (только автор)' })
  @ApiOkResponse({ standardSchema: messageSchema })
  @ApiErrors(400, 401, 403, 404, 409)
  @ApiIdempotencyKey()
  async edit(
    @GetUser() user: { id: string; permissions: readonly string[] },
    @Param('id', new ZodValidationPipe(uuidSchema)) conversationId: string,
    @Param('messageId', new ZodValidationPipe(uuidSchema)) messageId: string,
    @Body({
      schema: pollEditBodySchema,
      pipes: [new ZodValidationPipe(pollEditBodySchema)],
    })
    dto: PollEditBody,
  ): Promise<ChatMessage> {
    const result = await this.polls.edit(user, conversationId, messageId, dto);
    return this.mapper.toDto(result.message, { viewerId: user.id, members: result.members });
  }

  @Post('messages/:messageId/poll/options')
  @HttpCode(200)
  @Audit({ action: 'chat.poll_option_add', entity: 'message' })
  @ApiOperation({ summary: 'Добавить свой вариант в открытый опрос' })
  @ApiOkResponse({ standardSchema: messageSchema })
  @ApiErrors(400, 401, 403, 404, 409)
  @ApiIdempotencyKey()
  async addOption(
    @GetUser() user: { id: string; permissions: readonly string[] },
    @Param('id', new ZodValidationPipe(uuidSchema)) conversationId: string,
    @Param('messageId', new ZodValidationPipe(uuidSchema)) messageId: string,
    @Body({
      schema: pollOptionAddSchema,
      pipes: [new ZodValidationPipe(pollOptionAddSchema)],
    })
    dto: PollOptionAddBody,
  ): Promise<ChatMessage> {
    const result = await this.pollOptions.addOption(user, conversationId, messageId, dto);
    return this.mapper.toDto(result.message, { viewerId: user.id, members: result.members });
  }

  @Get('messages/:messageId/poll/voters')
  @ApiOperation({ summary: 'Кто как голосовал (только открытый опрос)' })
  @ApiOkResponse({ standardSchema: pollVotersResultSchema })
  @ApiErrors(401, 403, 404)
  async voters(
    @GetUser() user: { id: string; permissions: readonly string[] },
    @Param('id', new ZodValidationPipe(uuidSchema)) conversationId: string,
    @Param('messageId', new ZodValidationPipe(uuidSchema)) messageId: string,
  ): Promise<PollVotersResult> {
    return this.polls.voters(user, conversationId, messageId);
  }

  @Get('messages/:messageId/poll/export.xlsx')
  @Audit({ action: 'chat.poll_export', entity: 'message' })
  @ApiOperation({ summary: 'Выгрузить результаты опроса в Excel (.xlsx)' })
  @ApiProduces('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
  @ApiErrors(401, 403, 404)
  async export(
    @GetUser() user: { id: string; permissions: readonly string[] },
    @Param('id', new ZodValidationPipe(uuidSchema)) conversationId: string,
    @Param('messageId', new ZodValidationPipe(uuidSchema)) messageId: string,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<StreamableFile> {
    const { buffer, fileName } = await this.polls.export(user, conversationId, messageId);
    reply.header(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    // ASCII fallback + RFC 5987: старые клиенты не ломаются на кириллице.
    reply.header(
      'Content-Disposition',
      `attachment; filename="poll.xlsx"; filename*=UTF-8''${encodeURIComponent(fileName)}`,
    );
    reply.header('Content-Length', buffer.byteLength);
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('Cache-Control', 'no-store');
    // passthrough + StreamableFile: ответ уходит ПОСЛЕ цепочки интерсепторов,
    // аудит `chat.poll_export` не теряется при быстром закрытии сокета.
    return new StreamableFile(buffer);
  }
}
