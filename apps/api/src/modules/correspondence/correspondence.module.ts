import { Module, forwardRef } from '@nestjs/common';

import { USER_PROFILE_READER } from '../../core/ports/user-profile.port.js';
import { UserProfileProvider } from '../../core/ports/user-profile.provider.js';
import { ChatPortsModule } from '../chat/chat-ports.module.js';
import { CrmPortsModule } from '../crm/crm-ports.module.js';
import { CustomFieldsPortsModule } from '../custom-fields/custom-fields-ports.module.js';
import { DictionariesPortsModule } from '../dictionaries/dictionaries-ports.module.js';
import { RegistriesPortsModule } from '../registries/registries-ports.module.js';
import { TasksPortsModule } from '../tasks/tasks-ports.module.js';
import { ViewsPortsModule } from '../views/views-ports.module.js';
import { WorkflowsPortsModule } from '../workflows/workflows-ports.module.js';
import { LetterFileAccess } from './access/letter-file-access.js';
import { LetterFieldValuesCleanupHandler } from './events/letter-field-values-cleanup.handler.js';
import {
  LetterAssignmentAssignedHandler,
  LetterAssignmentCreatedHandler,
  LetterAssignmentDeletedHandler,
  LetterAssignmentMembersRunner,
  LetterAssignmentParticipantsHandler,
} from './events/letter-assignment-members.handler.js';
import { LetterAssignmentStatsHandler } from './events/letter-assignment-stats.handler.js';
import { LetterAudienceService } from './events/letter-audience.service.js';
import { LetterFormulaLifecycleHandler } from './events/letter-formula-lifecycle.handler.js';
import { LetterProjectPrivacyHandler } from './events/letter-project-privacy.handler.js';
import {
  LetterHoldersHandler,
  LetterHoldersPublishedHandler,
  LetterHoldersRunner,
  LetterHoldersUserDeactivatedHandler,
} from './events/letter-holders.handler.js';
import {
  LetterFormulaDefinitionHandler,
  LetterFormulaRecalcHandler,
  LetterFormulaRegisteredHandler,
} from './events/letter-formula-recalc.handler.js';
import { LetterWorkCalendarFormulaHandler } from './events/letter-work-calendar-formula.handler.js';
import {
  LetterFormulaNodeSourceHandler,
  LetterFormulaProjectSourceHandler,
  LetterFormulaTaskSourceHandler,
  LetterFormulaTaskTypeChangedHandler,
} from './events/letter-formula-source.handler.js';
import {
  LetterFormulaAssignedSourceHandler,
  LetterFormulaDeletedSourceHandler,
  LetterFormulaNodeDeletedSourceHandler,
  LetterFormulaStageSourceHandler,
  LetterFormulaTaskSystemRunner,
} from './events/letter-formula-system-source.handler.js';
import { LetterFormulaRecalcQueue } from './events/letter-formula-recalc.queue.js';
import { LetterFormulaRecalcWorker } from './events/letter-formula-recalc.worker.js';
import {
  LetterFormulaRegistryCreatedHandler,
  LetterFormulaRegistryDeletedHandler,
  LetterFormulaRegistryMetaHandler,
  LetterFormulaRegistryRunner,
  LetterFormulaRegistryUpdatedHandler,
  LetterFormulaTypeVisibilityHandler,
} from './events/letter-formula-registry.handler.js';
import { LetterHistoryRepository } from './history/letter-history.repository.js';
import { LetterHistoryService } from './history/letter-history.service.js';
import { LetterAttachedRefsRepository } from './letters/letter-attached-refs.repository.js';
import { LetterAttachedRefsValidator } from './letters/letter-attached-refs.validator.js';
import { LetterAssignmentsService } from './letters/letter-assignments.service.js';
import { LetterAttachmentsRepository } from './letters/letter-attachments.repository.js';
import { LetterCountersRepository } from './letters/letter-counters.repository.js';
import { LetterCountersService } from './letters/letter-counters.service.js';
import { LetterDtoMapper } from './letters/letter-dto.mapper.js';
import { LetterFieldsValidator } from './letters/letter-fields.validator.js';
import { LetterFieldsWriter } from './letters/letter-fields.writer.js';
import { LetterFormulaController } from './letters/letter-formula.controller.js';
import { LetterFormulaService } from './letters/letter-formula.service.js';
import { LetterHoldersRepository } from './letters/letter-holders.repository.js';
import { LetterHoldersService } from './letters/letter-holders.service.js';
import { LetterPressController } from './letters/letter-press.controller.js';
import { LetterRelationsController } from './letters/letter-relations.controller.js';
import { LetterRelationsRepository } from './letters/letter-relations.repository.js';
import { LetterResolutionWriter } from './letters/letter-resolution.writer.js';
import { LettersController } from './letters/letters.controller.js';
import { LettersManualCreateService } from './letters/letters-manual-create.service.js';
import { LettersMainDocumentService } from './letters/letters-main-document.service.js';
import { LettersMutationService } from './letters/letters-mutation.service.js';
import { LettersAttachmentsService } from './letters/letters-attachments.service.js';
import { LettersOutgoingService } from './letters/letters-outgoing.service.js';
import { LettersExtRepository } from './letters/letters-ext.repository.js';
import { LettersExtService } from './letters/letters-ext.service.js';
import { LettersQueryService } from './letters/letters-query.service.js';
import { LettersRelationService } from './letters/letters-relation.service.js';
import { LettersRepository } from './letters/letters.repository.js';
import { LetterSearchSourceProvider } from './search/letter-search-source.provider.js';
import { CorrespondenceDashboardProvider } from './dashboard/correspondence-dashboard.provider.js';
import { LettersTreeService } from './letters/letters-tree.service.js';
import { LetterThreadingService } from './letters/letter-threading.service.js';
import { LetterBodyPdfQueue } from './mail/body-pdf/letter-body-pdf.queue.js';
import { LetterBodyPdfService } from './mail/body-pdf/letter-body-pdf.service.js';
import { LetterBodyPdfWorker } from './mail/body-pdf/letter-body-pdf.worker.js';
import {
  LetterOutgoingMailService,
  LetterSendRequestedHandler,
} from './mail/letter-outgoing-mail.service.js';
import { MailInboxService } from './mail/mail-inbox.service.js';
import { MailLetterWriter } from './mail/mail-letter-writer.js';
import { ProjectsPortsModule } from '../projects/projects-ports.module.js';
import { MailModule } from './mail/mail.module.js';
import { MailPollJob } from './mail/mail-poll.job.js';
import { SMTP_OUTBOX_CALLBACKS, SmtpOutboxTransport } from './mail/smtp-outbox.transport.js';
import { LetterFormApplier } from './workflow/letter-form.applier.js';
import { LetterOutgoingFormApplier } from './workflow/letter-outgoing-form.applier.js';
import { LetterPressEvents } from './workflow/letter-press-events.js';
import { LetterPressHostRepository } from './workflow/letter-press-host.repository.js';
import { LetterPressHost } from './workflow/letter-press-host.js';
import { LetterStageMover } from './workflow/letter-stage.mover.js';
import { LetterStepTarget } from './workflow/letter-step-target.js';
import { LetterTransitionsService } from './workflow/letter-transitions.service.js';
import { LetterWorkflowAdapter } from './workflow/letter-workflow.adapter.js';
import { CorrespondenceStorageUsageContributor } from './storage-usage.provider.js';

/**
 * Модуль корреспонденции (#55, ADR-0027): письма на движке «Процессы»
 * (категория `letter`) — очередь «Новые», регистрация с нумерацией,
 * журналы «Входящие»/«Исходящие», карточка с реквизитами, файлами и
 * историей, чат письма (мост через порт `LETTER_CHAT_READER`), правка
 * регистрационных данных и удаление спама. Изоляция (I3/I6): типы, стадии и
 * движок — порты «Процессов»; корреспондент и подписант — порт CRM;
 * справочник способов поступления — порт справочников; файлы — порт
 * `FILE_STORAGE`/`FILE_OBJECT_READER`; сотрудники — read-порт core. Флаг
 * `correspondence` (I10). Адаптер маршрута регистрируется DiscoveryService
 * по `static readonly workflowCategory = 'letter'`.
 */
@Module({
  imports: [
    WorkflowsPortsModule,
    CustomFieldsPortsModule,
    CrmPortsModule,
    DictionariesPortsModule,
    // Read-порт проектов (#52): привязка письма (валидатор) и ссылка
    // project в DTO (маппер) — без прямого доступа к таблицам проектов.
    ProjectsPortsModule,
    // Порты задач (#463): «поручения письма» и круг участников поручений
    // читаются только портом `TASK_ORIGIN_READER` (I3); циклов модулей нет —
    // TasksPortsModule тянет порты проектов/атрибутов/движка, а не наш модуль.
    TasksPortsModule,
    // Read-порт чата (#465): батчевый индикатор «Новое в чате» для строк журнала.
    ChatPortsModule,
    forwardRef(() => RegistriesPortsModule),
    forwardRef(() => ViewsPortsModule),
    MailModule,
  ],
  controllers: [
    LettersController,
    LetterRelationsController,
    LetterFormulaController,
    // Сбор отметок письма (#463): `/letters/:id/press/submit|withdraw|return|exclude` —
    // цикл раунда в движке, контроллер у владельца записи (как у задачи).
    LetterPressController,
  ],
  providers: [
    UserProfileProvider,
    { provide: USER_PROFILE_READER, useClass: UserProfileProvider },
    // Источник поисковой проекции «письмо» (#952): маркер searchSourceType.
    LetterSearchSourceProvider,
    // BI-источник Главной «корреспонденция» (#1201, ADR-0058).
    CorrespondenceDashboardProvider,
    // Репозитории — единственная точка доступа к таблицам модуля (patterns.md).
    LettersRepository,
    LetterAttachmentsRepository,
    LettersExtRepository,
    LetterRelationsRepository,
    LetterAttachedRefsRepository,
    // Держатели «требует моего действия» (#463, ADR-0026 п.2): таблица
    // `letter_action_holders`, пересчёт по событиям письма и публикации
    // маршрута; карточка читает проекцию, журнал и счётчик (#465) — её же.
    LetterHoldersRepository,
    LetterHoldersService,
    LetterHoldersRunner,
    LetterHoldersHandler,
    LetterHoldersPublishedHandler,
    LetterHoldersUserDeactivatedHandler,
    // Адресная маршрутизация realtime-событий корреспонденции (#465).
    LetterAudienceService,
    // Проекция колонок «Поручения» и «Часы» по событиям задач (#465).
    LetterAssignmentStatsHandler,
    // Счётчики значка «Корреспонденция» и вкладки «Новые» (#465).
    LetterCountersRepository,
    LetterCountersService,
    // Уборка значений удалённого атрибута (#582): событие custom_field.definition_changed.
    LetterFieldValuesCleanupHandler,
    // Круг письма по поручениям (#463): события задач пересобирают роль `task`
    // в `letter_participants` через порт «задачи, созданные из записи».
    LetterAssignmentMembersRunner,
    LetterAssignmentCreatedHandler,
    LetterAssignmentAssignedHandler,
    LetterAssignmentParticipantsHandler,
    LetterAssignmentDeletedHandler,
    // Формулы ячеек атрибутов письма (#632): писатель значений, мутации
    // формулы (PUT/DELETE у владельца хоста, I3) и пересчёт по событиям.
    LetterFieldsWriter,
    LetterFormulaService,
    LetterFormulaRecalcHandler,
    LetterFormulaRegisteredHandler,
    LetterFormulaDefinitionHandler,
    LetterWorkCalendarFormulaHandler,
    // Уборка ячеек удалённого письма (#632).
    LetterFormulaLifecycleHandler,
    // Формулы писем по событиям-источникам (#632): значения задач, проектов
    // и папок, прочитанные по атрибуту-ссылке (I3 — пишутся только письма).
    LetterFormulaTaskSourceHandler,
    LetterFormulaTaskTypeChangedHandler,
    // Общий пересчёт писем по системным полям задачи (стадия/ответственный):
    // зависит от него каждый из системных handler'ов ниже.
    LetterFormulaTaskSystemRunner,
    LetterFormulaStageSourceHandler,
    LetterFormulaAssignedSourceHandler,
    LetterFormulaDeletedSourceHandler,
    LetterFormulaProjectSourceHandler,
    LetterFormulaNodeSourceHandler,
    LetterFormulaNodeDeletedSourceHandler,
    // Пересчёт формул писем по событиям строк реестров (#636): ВПР и ссылки.
    LetterFormulaRecalcQueue,
    LetterFormulaRecalcWorker,
    LetterFormulaRegistryRunner,
    LetterFormulaRegistryCreatedHandler,
    LetterFormulaRegistryUpdatedHandler,
    LetterFormulaRegistryDeletedHandler,
    LetterFormulaRegistryMetaHandler,
    LetterFormulaTypeVisibilityHandler,
    LetterFileAccess,
    LetterHistoryRepository,
    LetterDtoMapper,
    LettersQueryService,
    // Ext-список писем (#435): фильтр/сортировка/группы/итоги сырым SQL.
    LettersExtService,
    LettersTreeService,
    LettersRelationService,
    LetterFieldsValidator,
    // Единый писатель реквизитов резолюции (#463): окно «На исполнение»,
    // шаг «Изменить поля» и «Расписать сразу» — один путь данных и событий.
    LetterResolutionWriter,
    // Блок «Поручения» письма (#463): GET /letters/:id/assignments.
    LetterAssignmentsService,
    LetterAttachedRefsValidator,
    LetterThreadingService,
    LetterFormApplier,
    LetterOutgoingFormApplier,
    LetterStageMover,
    LetterWorkflowAdapter,
    // Сбор отметок письма (#463, «Ознакомлен»): хост категории `letter`
    // (блокировка, права, роли и видимость, события `letter_press_*`),
    // его события и SQL публикации. Реестр движка находит хост по
    // `static readonly pressCategory` (DiscoveryService).
    LetterPressHost,
    LetterPressEvents,
    LetterPressHostRepository,
    // Цель шагов кнопок «Процессов» для письма (#634): шаг меняет письмо
    // через порт, реализацию реестр находит по `stepRecordKind`.
    LetterStepTarget,
    LettersMutationService,
    LettersManualCreateService,
    LettersOutgoingService,
    LettersAttachmentsService,
    LettersMainDocumentService,
    LetterTransitionsService,
    LetterHistoryService,
    // Доменный цикл приёма почты (#56): живёт здесь — зависим от сервисов писем
    // (репозиторий, цепочки), транспортная обвязка — MailModule.
    MailLetterWriter,
    MailInboxService,
    MailPollJob,
    LetterOutgoingMailService,
    LetterSendRequestedHandler,
    { provide: SMTP_OUTBOX_CALLBACKS, useExisting: LetterOutgoingMailService },
    SmtpOutboxTransport,
    // «Основной документ письма» #56: фоновая PDF-копия тела (BullMQ) —
    // кандидат основного документа, конвертация через порт DOCUMENT_CONVERTER
    // (реализация — files/Gotenberg, тот же конвертер, что у производных).
    LetterBodyPdfQueue,
    LetterBodyPdfService,
    LetterBodyPdfWorker,
    // Контрибьютор принадлежности файлов писем (защита официальных документов, #1238).
    CorrespondenceStorageUsageContributor,
    // Очистка текстового кэша вложений писем при смене приватности проекта (ADR-0050, #1709).
    LetterProjectPrivacyHandler,
  ],
})
export class CorrespondenceModule {}
