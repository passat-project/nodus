import { Controller, Delete, HttpCode, Param, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiParam, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import type { AuthUser } from '@nodus/contracts';

import { GetUser } from '../../../core/decorators/get-user.decorator.js';
import { RequireFeature } from '../../../core/decorators/require-feature.decorator.js';
import { ApiErrors } from '../../../core/openapi/api-errors.decorator.js';
import { ZodValidationPipe } from '../../../core/pipes/zod-validation.pipe.js';
import { ProjectPinsService } from './project-pins.service.js';

const idParamSchema = z.uuid();

/**
 * Контроллер личного закрепления проектов («скрепка» вверху журнала).
 * Вынесен из `ProjectsController` (I5, одна ответственность).
 */
@ApiTags('projects')
@ApiBearerAuth()
@RequireFeature('projects')
@Controller('projects')
export class ProjectPinsController {
  constructor(private readonly pinsService: ProjectPinsService) {}

  @Post(':id/pin')
  @HttpCode(204)
  @ApiParam({ name: 'id', description: 'UUID проекта', schema: { type: 'string', format: 'uuid' } })
  @ApiOperation({
    summary: 'Закрепить проект вверху журнала для текущего пользователя',
  })
  @ApiErrors(400, 401, 404)
  pin(
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
    @GetUser() user: AuthUser,
  ): Promise<void> {
    return this.pinsService.pin(user, id);
  }

  @Delete(':id/pin')
  @HttpCode(204)
  @ApiParam({ name: 'id', description: 'UUID проекта', schema: { type: 'string', format: 'uuid' } })
  @ApiOperation({
    summary: 'Открепить проект из верхней части журнала для текущего пользователя',
  })
  @ApiErrors(400, 401, 404)
  unpin(
    @Param('id', new ZodValidationPipe(idParamSchema)) id: string,
    @GetUser() user: AuthUser,
  ): Promise<void> {
    return this.pinsService.unpin(user, id);
  }
}
