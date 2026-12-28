/* eslint-disable nodus-internal/max-lines-warn -- контроллер писем: маршруты одного префикса, ext-роутинг списка #435 добавил 5 строк */
import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { z } from 'zod';
import {
  addLetterParticipantBodySchema,
  createLetterFieldsSchema,
  createOutgoingLetterBodySchema,
  executeActionBodySchema,
  executeLetterTransitionResultSchema,
  executeTransitionBodySchema,
  letterAssignmentsSchema,
  letterCountersSchema,
  letterDetailSchema,
  letterHistoryEntrySchema,
  letterListItemSchema,
  letterResolversSchema,
  hasListExt,
  listLettersQuerySchema,
  listResultSchema,
  paginatedSchema,
  Permission,
  setLetterMainDocumentBodySchema,
  taskStageSchema,
  updateLetterBodySchema,
  workflowActionSchema,
  workflowTransitionSchema,
  type AddLetterParticipantBody,
  type AuthUser,
  type CreateLetterFields,
  type CreateOutgoingLetterBody,
  type ExecuteActionBody,
  type ExecuteLetterTransitionResult,
  type ExecuteTransitionBody,
  type TaskStage,
  type WorkflowAction,
  type SetLetterMainDocumentBody,
  type UpdateLetterBody,
  type LetterAssignments,
  type LetterCounters,
  type LetterDetail,
  type LetterHistoryEntry,
  type LetterListItem,
  type LetterResolvers,
  type ListLettersQuery,
  type ListResult,
  type Paginated,
  type WorkflowTransition,
} from '@nodus/contracts';
import type { FastifyRequest } from 'fastify';

import { Audit } from '../../../core/decorators/audit.decorator.js';
import { GetUser } from '../../../core/decorators/get-user.decorator.js';
import { RequireFeature } from '../../../core/decorators/require-feature.decorator.js';
import { RequirePermissions } from '../../../core/decorators/require-permissions.decorator.js';
import { ApiErrors } from '../../../core/openapi/api-errors.decorator.js';
import { ApiIdempotencyKey } from '../../../core/openapi/api-idempotency.decorator.js';
import { ZodValidationPipe } from '../../../core/pipes/zod-validation.pipe.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import { ErrorCode } from '@nodus/contracts';
import { LetterHistoryService } from '../history/letter-history.service.js';
import { LetterAssignmentsService } from './letter-assignments.service.js';
import { LetterCountersService } from './letter-counters.service.js';
import { hasJournalQueryParams } from './letter-journal-sql.js';
import { LettersMainDocumentService } from './letters-main-document.service.js';
import { LettersManualCreateService } from './letters-manual-create.service.js';
import { LettersMutationService } from './letters-mutation.service.js';
import {
  LettersAttachmentsService,
  type OutgoingAttachmentUploadRole,
} from './letters-attachments.service.js';
import { LettersOutgoingService } from './letters-outgoing.service.js';
import { LettersExtService } from './letters-ext.service.js';
import { LettersQueryService } from './letters-query.service.js';
import { readLetterMultipart } from './letter-upload.js';
import { LetterTransitionsService } from '../workflow/letter-transitions.service.js';

const uuid = new ZodValidationPipe(z.uuid());
const uploadAttachmentRoleSchema = z.enum(['main', 'attachment', 'signed_scan']);
const historyQuery = z.object({
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
});

/**
 * Письма (`/api/v1/letters`, #55; #464 — исходящие): «Новые», «Входящие»,
 * «Исходящие», карточка, ручное создание входящего (multipart), создание
 * исходящего и загрузка/удаление его файлов, правка реквизитов, спам,
 * присоединение к обсуждению и приглашение коллег, личный признак «просмотрено»,
 * кнопки маршрута и история. Связи «ответ на»/«вложено в» и дерево «ёлочки»
 * (#461) — отдельный `LetterRelationsController`. Модуль за флагом
 * `correspondence` (I10).
 */
@ApiTags('correspondence')
@ApiBearerAuth()
@RequireFeature('correspondence')
@Controller('letters')
export class LettersController {
  constructor(
    private readonly query: LettersQueryService,
    private readonly ext: LettersExtService,
    private readonly mutations: LettersMutationService,
    private readonly manualCreate: LettersManualCreateService,
    private readonly outgoing: LettersOutgoingService,
    private readonly attachments: LettersAttachmentsService,
    private readonly mainDocument: LettersMainDocumentService,
    private readonly transitions: LetterTransitionsService,
    private readonly history: LetterHistoryService,
    private readonly assignments: LetterAssignmentsService,
    private readonly countersService: LetterCountersService,
  ) {}

  @Get()
  @ApiOperation({
    summary:
      'Список писем: box=new|incoming|outgoing, поиск, курсор; пресеты, фильтры #465 и ?filter/&sort/&group/&totals (#435) — ext-конвейер',
  })
  @ApiOkResponse({ standardSchema: listResultSchema(letterListItemSchema) })
  @ApiErrors(400, 401, 403, 422)
  list(
    @GetUser() user: AuthUser,
    @Query({
      schema: listLettersQuerySchema,
      pipes: [new ZodValidationPipe(listLettersQuerySchema)],
    })
    q: ListLettersQuery,
  ): Promise<ListResult<LetterListItem>> {
    // Расширение (#435, #465, #1964): ext-параметры, параметры журнала или текстовый
    // `search` идут через ext-конвейер с единым умным SQL-поиском (ё↔е, номера без дефисов).
    return hasListExt(q) || hasJournalQueryParams(q) || Boolean(q.search?.trim())
      ? this.ext.list(user, q)
      : this.query.list(user, q);
  }

  @Get('counters')
  @ApiOperation({
    summary:
      'Счётчики раздела «Корреспонденция» (#465): «требует моего действия» и «Новые» (единый SQL с пресетом)',
  })
  @ApiOkResponse({ standardSchema: letterCountersSchema })
  @ApiErrors(401)
  counters(@GetUser() user: AuthUser): Promise<LetterCounters> {
    return this.countersService.counters(user);
  }

  @Get('resolvers')
  @ApiOperation({ summary: 'Адресаты «Принимают решения» (держатели correspondence.resolve)' })
  @ApiOkResponse({ standardSchema: letterResolversSchema })
  @ApiErrors(401)
  resolvers(): Promise<LetterResolvers> {
    return this.query.resolvers();
  }

  @Get('stages')
  @ApiOperation({ summary: 'Каталог живых стадий процессов писем (для фильтра списка, #1319)' })
  @ApiOkResponse({ standardSchema: z.array(taskStageSchema) })
  @ApiErrors(401)
  stages(@GetUser() user: AuthUser): Promise<TaskStage[]> {
    return this.query.stages(user);
  }

  @Post()
  @RequirePermissions(Permission.CORRESPONDENCE_REGISTER)
  @Audit({ action: 'correspondence.letter_create', entity: 'letter' })
  @ApiOperation({ summary: 'Ручное создание входящего (multipart: typeId, mainIndex, файлы)' })
  @ApiCreatedResponse({ standardSchema: letterDetailSchema })
  @ApiErrors(400, 401, 403, 404, 413)
  @ApiIdempotencyKey()
  async create(@GetUser() user: AuthUser, @Req() request: FastifyRequest): Promise<LetterDetail> {
    const body = await readLetterMultipart(request);
    try {
      const parsed = createLetterFieldsSchema.safeParse(body.fields);
      if (!parsed.success) {
        throw new DomainException(ErrorCode.VALIDATION_FAILED, 'Invalid letter fields', {
          fields: parsed.error.issues.map((issue) => issue.path.join('.')),
        });
      }
      const fields: CreateLetterFields = parsed.data;
      return await this.manualCreate.create(user, fields, body.files);
    } finally {
      await body.cleanup();
    }
  }

  @Post('outgoing')
  @Audit({ action: 'correspondence.letter_outgoing_create', entity: 'letter' })
  @ApiOperation({ summary: 'Создать исходящее письмо (черновик или ответ на входящее, #464)' })
  @ApiCreatedResponse({ standardSchema: letterDetailSchema })
  @ApiErrors(400, 401, 403, 404, 422)
  @ApiIdempotencyKey()
  createOutgoing(
    @GetUser() user: AuthUser,
    @Body({
      schema: createOutgoingLetterBodySchema,
      pipes: [new ZodValidationPipe(createOutgoingLetterBodySchema)],
    })
    body: CreateOutgoingLetterBody,
  ): Promise<LetterDetail> {
    return this.outgoing.create(user, body);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Карточка письма' })
  @ApiOkResponse({ standardSchema: letterDetailSchema })
  @ApiErrors(400, 401, 404)
  detail(@GetUser() user: AuthUser, @Param('id', uuid) id: string): Promise<LetterDetail> {
    return this.query.detail(user, id);
  }

  @Get(':id/assignments')
  @ApiOperation({ summary: 'Поручения письма (созданные из него задачи) и итог блока' })
  @ApiOkResponse({ standardSchema: letterAssignmentsSchema })
  @ApiErrors(400, 401, 404)
  assignmentsOf(
    @GetUser() user: AuthUser,
    @Param('id', uuid) id: string,
  ): Promise<LetterAssignments> {
    return this.assignments.list(user, id);
  }

  @Patch(':id')
  @Audit({ action: 'correspondence.letter_update', entity: 'letter' })
  @ApiOperation({
    summary:
      'Правка реквизитов письма (канцелярия всегда; автор/участники — в черновике исходящего)',
  })
  @ApiOkResponse({ standardSchema: letterDetailSchema })
  @ApiErrors(400, 401, 403, 404, 409, 422)
  @ApiIdempotencyKey()
  update(
    @GetUser() user: AuthUser,
    @Param('id', uuid) id: string,
    @Body({
      schema: updateLetterBodySchema,
      pipes: [new ZodValidationPipe(updateLetterBodySchema)],
    })
    body: UpdateLetterBody,
  ): Promise<LetterDetail> {
    return this.mutations.update(user, id, body);
  }

  @Post(':id/attachments')
  @HttpCode(200)
  @Audit({ action: 'correspondence.letter_attachments_upload', entity: 'letter' })
  @ApiOperation({
    summary: 'Загрузить файлы письма (multipart: role=main|attachment|signed_scan и файлы, #464)',
  })
  @ApiOkResponse({ standardSchema: letterDetailSchema })
  @ApiErrors(400, 401, 403, 404, 409, 413, 422)
  @ApiIdempotencyKey()
  async uploadAttachments(
    @GetUser() user: AuthUser,
    @Param('id', uuid) id: string,
    @Req() request: FastifyRequest,
  ): Promise<LetterDetail> {
    const body = await readLetterMultipart(request);
    try {
      const parsedRole = uploadAttachmentRoleSchema.safeParse(body.fields.role ?? 'attachment');
      if (!parsedRole.success) {
        throw new DomainException(ErrorCode.VALIDATION_FAILED, 'Invalid attachment role', {
          field: 'role',
        });
      }
      const role: OutgoingAttachmentUploadRole = parsedRole.data;
      return await this.attachments.upload(user, id, role, body.files);
    } finally {
      await body.cleanup();
    }
  }

  @Delete(':id/attachments/:attachmentId')
  @HttpCode(200)
  @Audit({ action: 'correspondence.letter_attachment_delete', entity: 'letter' })
  @ApiOperation({ summary: 'Удалить вложение черновика исходящего или скан подписи (#464)' })
  @ApiOkResponse({ standardSchema: letterDetailSchema })
  @ApiErrors(400, 401, 403, 404, 409)
  @ApiIdempotencyKey()
  deleteAttachment(
    @GetUser() user: AuthUser,
    @Param('id', uuid) id: string,
    @Param('attachmentId', uuid) attachmentId: string,
  ): Promise<LetterDetail> {
    return this.attachments.remove(user, id, attachmentId);
  }

  @Post(':id/main-document')
  @RequirePermissions(Permission.CORRESPONDENCE_REGISTER)
  @Audit({ action: 'correspondence.letter_main_document', entity: 'letter' })
  @ApiOperation({
    summary: 'Выбрать основной документ (звезда, только до регистрации; идемпотентно)',
  })
  @ApiOkResponse({ standardSchema: letterDetailSchema })
  @ApiErrors(400, 401, 403, 404, 409, 422)
  @ApiIdempotencyKey()
  setMainDocument(
    @GetUser() user: AuthUser,
    @Param('id', uuid) id: string,
    @Body({
      schema: setLetterMainDocumentBodySchema,
      pipes: [new ZodValidationPipe(setLetterMainDocumentBodySchema)],
    })
    body: SetLetterMainDocumentBody,
  ): Promise<LetterDetail> {
    return this.mainDocument.set(user, id, body.attachmentId);
  }

  @Post(':id/view')
  @HttpCode(204)
  @ApiOperation({ summary: 'Отметить письмо просмотренным (личный признак, идемпотентно)' })
  @ApiNoContentResponse()
  @ApiErrors(400, 401, 404)
  view(@GetUser() user: AuthUser, @Param('id', uuid) id: string): Promise<void> {
    return this.mutations.markViewed(user, id);
  }

  @Delete(':id')
  @HttpCode(204)
  @RequirePermissions(Permission.CORRESPONDENCE_REGISTER)
  @Audit({ action: 'correspondence.letter_spam_deleted', entity: 'letter' })
  @ApiOperation({ summary: 'Удалить как спам (только «Новое», физически)' })
  @ApiNoContentResponse()
  @ApiErrors(400, 401, 403, 404, 409)
  @ApiIdempotencyKey()
  remove(@GetUser() user: AuthUser, @Param('id', uuid) id: string): Promise<void> {
    return this.mutations.deleteSpam(user, id);
  }

  @Post(':id/join')
  @HttpCode(200)
  @Audit({ action: 'correspondence.letter_join', entity: 'letter' })
  @ApiOperation({ summary: 'Присоединиться к обсуждению (идемпотентно)' })
  @ApiOkResponse({ standardSchema: letterDetailSchema })
  @ApiErrors(400, 401, 404)
  @ApiIdempotencyKey()
  join(@GetUser() user: AuthUser, @Param('id', uuid) id: string): Promise<LetterDetail> {
    return this.mutations.join(user, id);
  }

  @Post(':id/participants')
  @HttpCode(200)
  @Audit({ action: 'correspondence.letter_participants_add', entity: 'letter' })
  @ApiOperation({
    summary: 'Пригласить коллегу в обсуждение (канцелярия всегда; автор — в черновике исходящего)',
  })
  @ApiOkResponse({ standardSchema: letterDetailSchema })
  @ApiErrors(400, 401, 403, 404)
  @ApiIdempotencyKey()
  addParticipant(
    @GetUser() user: AuthUser,
    @Param('id', uuid) id: string,
    @Body({
      schema: addLetterParticipantBodySchema,
      pipes: [new ZodValidationPipe(addLetterParticipantBodySchema)],
    })
    body: AddLetterParticipantBody,
  ): Promise<LetterDetail> {
    return this.mutations.addParticipants(user, id, body.userIds, body.role ?? 'participant');
  }

  @Get(':id/transitions')
  @ApiOperation({ summary: 'Кнопки маршрута письма (условия и окна)' })
  @ApiOkResponse({ standardSchema: z.array(workflowTransitionSchema) })
  @ApiErrors(400, 401, 404)
  available(
    @GetUser() user: AuthUser,
    @Param('id', uuid) id: string,
  ): Promise<WorkflowTransition[]> {
    return this.transitions.available(user, id);
  }

  @Post(':id/transitions/:transitionId')
  @HttpCode(200)
  @Audit({ action: 'correspondence.letter_transition', entity: 'letter' })
  @ApiOperation({ summary: 'Выполнить переход (регистрация выдаёт номер)' })
  @ApiOkResponse({ standardSchema: executeLetterTransitionResultSchema })
  @ApiErrors(400, 401, 403, 404, 409, 422)
  @ApiIdempotencyKey()
  execute(
    @GetUser() user: AuthUser,
    @Param('id', uuid) id: string,
    @Param('transitionId', uuid) transitionId: string,
    @Body({
      schema: executeTransitionBodySchema,
      pipes: [new ZodValidationPipe(executeTransitionBodySchema)],
    })
    body: ExecuteTransitionBody,
  ): Promise<ExecuteLetterTransitionResult> {
    return this.transitions.execute(user, id, transitionId, body);
  }

  @Get(':id/actions')
  @ApiOperation({ summary: 'Доступные действия письма (без смены статуса)' })
  @ApiOkResponse({ standardSchema: z.array(workflowActionSchema) })
  @ApiErrors(400, 401, 404)
  availableActions(
    @GetUser() user: AuthUser,
    @Param('id', uuid) id: string,
  ): Promise<WorkflowAction[]> {
    return this.transitions.availableActions(user, id);
  }

  @Post(':id/actions/:actionId/press')
  @HttpCode(200)
  @Audit({ action: 'correspondence.letter_action', entity: 'letter' })
  @ApiOperation({ summary: 'Нажать действие письма: данные окна, статус не меняется' })
  @ApiOkResponse({ standardSchema: executeLetterTransitionResultSchema })
  @ApiErrors(400, 401, 403, 404, 409, 422)
  @ApiIdempotencyKey()
  pressAction(
    @GetUser() user: AuthUser,
    @Param('id', uuid) id: string,
    @Param('actionId', uuid) actionId: string,
    @Body({
      schema: executeActionBodySchema,
      pipes: [new ZodValidationPipe(executeActionBodySchema)],
    })
    body: ExecuteActionBody,
  ): Promise<ExecuteLetterTransitionResult> {
    return this.transitions.pressAction(user, id, actionId, body);
  }

  @Get(':id/history')
  @ApiOperation({ summary: 'История письма (event log, курсор)' })
  @ApiOkResponse({ standardSchema: paginatedSchema(letterHistoryEntrySchema) })
  @ApiErrors(400, 401, 404)
  historyPage(
    @GetUser() user: AuthUser,
    @Param('id', uuid) id: string,
    @Query({ schema: historyQuery, pipes: [new ZodValidationPipe(historyQuery)] })
    q: z.infer<typeof historyQuery>,
  ): Promise<Paginated<LetterHistoryEntry>> {
    return this.history.list(user, id, q.cursor, q.limit);
  }
}
