import { Controller, Delete, HttpCode, Param } from '@nestjs/common';
import { ApiBearerAuth, ApiNoContentResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Permission } from '@nodus/contracts';
import { z } from 'zod';

import { Audit } from '../../../core/decorators/audit.decorator.js';
import { GetUser } from '../../../core/decorators/get-user.decorator.js';
import { RequireFeature } from '../../../core/decorators/require-feature.decorator.js';
import { RequirePermissions } from '../../../core/decorators/require-permissions.decorator.js';
import { ApiErrors } from '../../../core/openapi/api-errors.decorator.js';
import { ApiIdempotencyKey } from '../../../core/openapi/api-idempotency.decorator.js';
import { ZodValidationPipe } from '../../../core/pipes/zod-validation.pipe.js';
import { ConversationDeleteService } from './conversation-delete.service.js';

/**
 * Административное удаление беседы (`DELETE /api/v1/chat/conversations/:id`, #1688):
 * вынесено из `ConversationsController` для соблюдения I5 (≤ 300 строк).
 */
@ApiTags('chat')
@ApiBearerAuth()
@RequireFeature('chat')
@Controller('chat/conversations')
export class ConversationDeleteController {
  constructor(private readonly conversationDelete: ConversationDeleteService) {}

  @Delete(':id')
  @HttpCode(204)
  @RequirePermissions(Permission.CORE_ADMIN)
  @Audit({ action: 'chat.conversation_admin_delete', entity: 'conversation' })
  @ApiOperation({ summary: 'Полное удаление беседы администратором (право core.admin)' })
  @ApiNoContentResponse({ description: 'Беседа удалена полностью' })
  @ApiErrors(400, 401, 403, 404)
  @ApiIdempotencyKey()
  async deleteByAdmin(
    @GetUser() user: { id: string },
    @Param('id', new ZodValidationPipe(z.uuid())) id: string,
  ): Promise<void> {
    await this.conversationDelete.deleteByAdmin(user.id, id);
  }
}
