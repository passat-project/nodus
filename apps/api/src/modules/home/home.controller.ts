import { Body, Controller, Get, HttpCode, Post, Put } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  Permission,
  dashboardResponseSchema,
  dashboardSourcesResponseSchema,
  homeSummarySchema,
  saveDashboardBodySchema,
  widgetQueryBodySchema,
  widgetQueryResultSchema,
  type AuthUser,
  type DashboardResponse,
  type DashboardSourcesResponse,
  type HomeSummary,
  type SaveDashboardBody,
  type WidgetQueryBody,
  type WidgetQueryResult,
} from '@nodus/contracts';

import { Audit } from '../../core/decorators/audit.decorator.js';
import { GetUser } from '../../core/decorators/get-user.decorator.js';
import { RequirePermissions } from '../../core/decorators/require-permissions.decorator.js';
import { ApiErrors } from '../../core/openapi/api-errors.decorator.js';
import { ApiIdempotencyKey } from '../../core/openapi/api-idempotency.decorator.js';
import { ZodValidationPipe } from '../../core/pipes/zod-validation.pipe.js';
import { HomeDashboardService } from './home-dashboard.service.js';
import { HomeService } from './home.service.js';

/**
 * Контроллер Главной страницы (`/api/v1/home`, #100, #1201, ADR-0058):
 * - чтение и сохранение корпоративного сайта-дашборда (`home.manage`);
 * - каталог доступных BI-источников и открытых каналов новостей;
 * - выполнение декларативных BI-запросов виджетов с учётом прав смотрящего (I8);
 * - прежний агрегат `/home/summary` сохранён для обратной совместимости.
 */
@ApiTags('home')
@ApiBearerAuth()
@Controller('home')
export class HomeController {
  constructor(
    private readonly home: HomeService,
    private readonly dashboard: HomeDashboardService,
  ) {}

  @Get('summary')
  @ApiOperation({ summary: 'Витрина Главной: метрики компании и дни рождения' })
  @ApiOkResponse({ standardSchema: homeSummarySchema })
  @ApiErrors(401)
  getSummary(@GetUser() user: AuthUser): Promise<HomeSummary> {
    void user;
    return this.home.getSummary();
  }

  @Get('dashboard')
  @ApiOperation({ summary: 'Корпоративный дашборд Главной: документ раскладки и виджетов' })
  @ApiOkResponse({ standardSchema: dashboardResponseSchema })
  @ApiErrors(401)
  getDashboard(@GetUser() user: AuthUser): Promise<DashboardResponse> {
    void user;
    return this.dashboard.getHomeDashboard();
  }

  @Put('dashboard')
  @RequirePermissions(Permission.HOME_MANAGE)
  @Audit({ action: 'home.dashboard_save', entity: 'dashboard' })
  @ApiOperation({ summary: 'Сохранить раскладку Главной (оптимистичная блокировка ревизии)' })
  @ApiOkResponse({ standardSchema: dashboardResponseSchema })
  @ApiErrors(400, 401, 403, 409)
  @ApiIdempotencyKey()
  saveDashboard(
    @Body({
      schema: saveDashboardBodySchema,
      pipes: [new ZodValidationPipe(saveDashboardBodySchema)],
    })
    body: SaveDashboardBody,
    @GetUser() user: AuthUser,
  ): Promise<DashboardResponse> {
    return this.dashboard.saveHomeDashboard(body, user);
  }

  @Post('dashboard/reset')
  @HttpCode(200)
  @RequirePermissions(Permission.HOME_MANAGE)
  @Audit({ action: 'home.dashboard_reset', entity: 'dashboard' })
  @ApiOperation({ summary: 'Сбросить Главную к системному шаблону по умолчанию' })
  @ApiOkResponse({ standardSchema: dashboardResponseSchema })
  @ApiErrors(401, 403)
  @ApiIdempotencyKey()
  resetDashboard(@GetUser() user: AuthUser): Promise<DashboardResponse> {
    return this.dashboard.resetHomeDashboard(user);
  }

  @Get('sources')
  @ApiOperation({ summary: 'Доступные источники BI, метрики и открытые каналы новостей' })
  @ApiOkResponse({ standardSchema: dashboardSourcesResponseSchema })
  @ApiErrors(401)
  getSources(@GetUser() user: AuthUser): Promise<DashboardSourcesResponse> {
    return this.dashboard.getSources(user);
  }

  @Post('widgets/query')
  @HttpCode(200)
  @ApiOperation({ summary: 'Вычислить данные одного BI-виджета с учётом прав смотрящего' })
  @ApiOkResponse({ standardSchema: widgetQueryResultSchema })
  @ApiErrors(400, 401)
  queryWidget(
    @Body({
      schema: widgetQueryBodySchema,
      pipes: [new ZodValidationPipe(widgetQueryBodySchema)],
    })
    body: WidgetQueryBody,
    @GetUser() user: AuthUser,
  ): Promise<WidgetQueryResult> {
    return this.dashboard.queryWidget(body, user);
  }
}
