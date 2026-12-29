import { Body, Controller, HttpCode, Post, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { FastifyRequest } from 'fastify';
import {
  adminModeStatusSchema,
  enableAdminModeSchema,
  type AdminModeStatus,
  type AuthUser,
  type EnableAdminModeDto,
} from '@nodus/contracts';

import { GetUser } from '../../core/decorators/get-user.decorator.js';
import { ApiErrors } from '../../core/openapi/api-errors.decorator.js';
import { ApiIdempotencyKey } from '../../core/openapi/api-idempotency.decorator.js';
import { ZodValidationPipe } from '../../core/pipes/zod-validation.pipe.js';
import { AdminModeService } from './admin-mode.service.js';
import { REQUEST_SESSION_ID_KEY } from './jwt-auth.guard.js';
import { TokenService } from './token.service.js';

/**
 * Контроллер временного «Режима администратора» (`/api/v1/auth/admin-mode/*`, #2018):
 * выделен из `AuthController` для соблюдения SRP и лимита I5.
 */
@ApiTags('auth')
@Controller('auth/admin-mode')
export class AdminModeController {
  constructor(
    private readonly adminModeService: AdminModeService,
    private readonly tokenService: TokenService,
  ) {}

  @Post('enable')
  @HttpCode(200)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Включить временный режим администратора на 60 минут (#2018)' })
  @ApiOkResponse({ standardSchema: adminModeStatusSchema })
  @ApiErrors(400, 401, 403, 429)
  @ApiIdempotencyKey()
  enableAdminMode(
    @GetUser() user: AuthUser,
    @Body({
      schema: enableAdminModeSchema,
      pipes: [new ZodValidationPipe(enableAdminModeSchema)],
    })
    dto: EnableAdminModeDto,
    @Req() request: FastifyRequest,
  ): Promise<AdminModeStatus> {
    return this.adminModeService.enable(
      user.id,
      this.currentSessionId(request),
      dto.password,
      request.ip,
      request.headers['user-agent'] ?? null,
    );
  }

  @Post('disable')
  @HttpCode(200)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Немедленно выключить режим администратора (#2018)' })
  @ApiOkResponse({ standardSchema: adminModeStatusSchema })
  @ApiErrors(401)
  @ApiIdempotencyKey()
  disableAdminMode(
    @GetUser() user: AuthUser,
    @Req() request: FastifyRequest,
  ): Promise<AdminModeStatus> {
    return this.adminModeService.disable(
      user.id,
      this.currentSessionId(request),
      request.ip,
      request.headers['user-agent'] ?? null,
    );
  }

  private currentSessionId(request: FastifyRequest): string | null {
    const tokenSid = (request as FastifyRequest & { [REQUEST_SESSION_ID_KEY]?: string })[
      REQUEST_SESSION_ID_KEY
    ];
    if (tokenSid) return tokenSid.toLowerCase();
    const rawCookie = (request.cookies as Record<string, string | undefined>)[
      this.tokenService.config.refreshCookieName
    ];
    return this.tokenService.parseRefreshCookie(rawCookie)?.sessionId ?? null;
  }
}
