import { Body, Controller, HttpCode, Inject, Param, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import {
  ErrorCode,
  executeLetterTransitionResultSchema,
  pressExcludeBodySchema,
  pressReturnBodySchema,
  pressSubmitBodySchema,
  type AuthUser,
  type ExecuteLetterTransitionResult,
  type PressExcludeBody,
  type PressReturnBody,
  type PressSubmitBody,
} from '@nodus/contracts';

import { Audit } from '../../../core/decorators/audit.decorator.js';
import { GetUser } from '../../../core/decorators/get-user.decorator.js';
import { RequireFeature } from '../../../core/decorators/require-feature.decorator.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import { ApiErrors } from '../../../core/openapi/api-errors.decorator.js';
import { ApiIdempotencyKey } from '../../../core/openapi/api-idempotency.decorator.js';
import { ZodValidationPipe } from '../../../core/pipes/zod-validation.pipe.js';
import { WORKFLOW_PRESS, type WorkflowPress } from '../../workflows/press/workflow-press.port.js';
import { LetterTransitionsService } from '../workflow/letter-transitions.service.js';
import { LettersQueryService } from './letters-query.service.js';

const uuid = new ZodValidationPipe(z.uuid());

/** Категория записи: сбор отметок живёт в движке «Процессы» (#463). */
const CATEGORY = 'letter';

/**
 * Сбор отметок письма (#463, «Ознакомлен»): сдача своей отметки, отзыв,
 * выборочный возврат и снятие участников. Тело — личные разделы окна кнопки
 * (`TransitionFormInput`), ответ — карточка письма с новым раундом сбора и
 * пересчитанными кнопками. Кворум проверяется в той же транзакции; при нём
 * движок выполняет обычный переход кнопки, поэтому `press` в ответе —
 * завершённый раунд (read-only) или null.
 *
 * Видимость письма — той же функцией, что у карточки (Р7): невидимое письмо
 * отвечает 404 без оракула; цикл раунда — порт `WORKFLOW_PRESS` категории
 * `letter`.
 */
@ApiTags('correspondence')
@ApiBearerAuth()
@RequireFeature('correspondence')
@Controller('letters')
export class LetterPressController {
  constructor(
    @Inject(WORKFLOW_PRESS) private readonly press: WorkflowPress,
    private readonly query: LettersQueryService,
    private readonly transitions: LetterTransitionsService,
  ) {}

  @Post(':id/press/submit')
  @HttpCode(200)
  @Audit({ action: 'correspondence.letter_press_submit', entity: 'letter' })
  @ApiOperation({ summary: 'Сдать отметку сбора письма (ввод окна кнопки)' })
  @ApiOkResponse({ standardSchema: executeLetterTransitionResultSchema })
  @ApiErrors(400, 401, 403, 404, 409, 422)
  @ApiIdempotencyKey()
  async submit(
    @GetUser() user: AuthUser,
    @Param('id', uuid) id: string,
    @Body({
      schema: pressSubmitBodySchema,
      pipes: [new ZodValidationPipe(pressSubmitBodySchema)],
    })
    body: PressSubmitBody,
  ): Promise<ExecuteLetterTransitionResult> {
    const row = await this.query.visibleRow(user, id);
    // Незарегистрированное письмо видят только держатели права регистрации:
    // внешний нажавший после кворума (письмо ушло из «Новых») потерял бы
    // видимость — снимок карточки нужен, чтобы ответить 200, а не 404 после
    // уже выполненного перехода.
    const before = row.registeredAt === null ? await this.query.detail(user, id) : null;
    await this.press.submit(user, CATEGORY, id, body);
    try {
      return await this.result(user, id);
    } catch (error) {
      if (!before || !(error instanceof DomainException) || error.code !== ErrorCode.NOT_FOUND) {
        throw error;
      }
      const press = await this.press.latestView(user.id, CATEGORY, id);
      return { letter: { ...before, press }, transitions: [] };
    }
  }

  @Post(':id/press/withdraw')
  @HttpCode(200)
  @Audit({ action: 'correspondence.letter_press_withdraw', entity: 'letter' })
  @ApiOperation({ summary: 'Отозвать свою отметку до кворума' })
  @ApiOkResponse({ standardSchema: executeLetterTransitionResultSchema })
  @ApiErrors(400, 401, 403, 404, 409)
  @ApiIdempotencyKey()
  async withdraw(
    @GetUser() user: AuthUser,
    @Param('id', uuid) id: string,
  ): Promise<ExecuteLetterTransitionResult> {
    await this.query.visibleRow(user, id);
    await this.press.withdraw(user, CATEGORY, id);
    return this.result(user, id);
  }

  @Post(':id/press/return')
  @HttpCode(200)
  @Audit({ action: 'correspondence.letter_press_return', entity: 'letter' })
  @ApiOperation({ summary: 'Вернуть выбранные отметки на доработку (расписавший)' })
  @ApiOkResponse({ standardSchema: executeLetterTransitionResultSchema })
  @ApiErrors(400, 401, 403, 404, 409, 422)
  @ApiIdempotencyKey()
  async returnSelected(
    @GetUser() user: AuthUser,
    @Param('id', uuid) id: string,
    @Body({
      schema: pressReturnBodySchema,
      pipes: [new ZodValidationPipe(pressReturnBodySchema)],
    })
    body: PressReturnBody,
  ): Promise<ExecuteLetterTransitionResult> {
    await this.query.visibleRow(user, id);
    await this.press.returnEntries(user, CATEGORY, id, body);
    return this.result(user, id);
  }

  @Post(':id/press/exclude')
  @HttpCode(200)
  @Audit({ action: 'correspondence.letter_press_exclude', entity: 'letter' })
  @ApiOperation({ summary: 'Снять участников с открытого сбора (расписавший)' })
  @ApiOkResponse({ standardSchema: executeLetterTransitionResultSchema })
  @ApiErrors(400, 401, 403, 404, 409)
  @ApiIdempotencyKey()
  async excludeSelected(
    @GetUser() user: AuthUser,
    @Param('id', uuid) id: string,
    @Body({
      schema: pressExcludeBodySchema,
      pipes: [new ZodValidationPipe(pressExcludeBodySchema)],
    })
    body: PressExcludeBody,
  ): Promise<ExecuteLetterTransitionResult> {
    await this.query.visibleRow(user, id);
    await this.press.excludeEntries(user, CATEGORY, id, body);
    return this.result(user, id);
  }

  private async result(user: AuthUser, id: string): Promise<ExecuteLetterTransitionResult> {
    const [letter, transitions] = await Promise.all([
      this.query.detail(user, id),
      this.transitions.available(user, id),
    ]);
    return { letter, transitions };
  }
}
