import { Body, Controller, HttpCode, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  customFieldFilterPreviewBodySchema,
  customFieldFilterPreviewResponseSchema,
  Permission,
  type AuthUser,
  type CustomFieldFilterPreviewBody,
  type CustomFieldFilterPreviewResponse,
} from '@nodus/contracts';

import { GetUser } from '../../../core/decorators/get-user.decorator.js';
import { RequirePermissions } from '../../../core/decorators/require-permissions.decorator.js';
import { ApiErrors } from '../../../core/openapi/api-errors.decorator.js';
import { ZodValidationPipe } from '../../../core/pipes/zod-validation.pipe.js';
import { FilterPreviewService } from './filter-preview.service.js';

/**
 * Предпросмотр фильтра выбора ссылочного атрибута (`POST /api/v1/custom-fields/filter-preview`, #1749).
 * Возвращает число видимых текущему настройщику записей, удовлетворяющих `filterTree`.
 */
@ApiTags('custom-fields')
@ApiBearerAuth()
@Controller('custom-fields')
export class FilterPreviewController {
  constructor(private readonly filterPreview: FilterPreviewService) {}

  @Post('filter-preview')
  @HttpCode(200)
  @RequirePermissions(Permission.CUSTOM_FIELD_MANAGE)
  @ApiOperation({ summary: 'Предпросмотр числа записей по фильтру ссылочного атрибута (#1749)' })
  @ApiOkResponse({ standardSchema: customFieldFilterPreviewResponseSchema })
  @ApiErrors(400, 401, 403, 422)
  preview(
    @Body({
      schema: customFieldFilterPreviewBodySchema,
      pipes: [new ZodValidationPipe(customFieldFilterPreviewBodySchema)],
    })
    dto: CustomFieldFilterPreviewBody,
    @GetUser() actor: AuthUser,
  ): Promise<CustomFieldFilterPreviewResponse> {
    return this.filterPreview.preview(dto, actor);
  }
}
