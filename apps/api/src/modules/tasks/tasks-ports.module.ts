import { Module, forwardRef } from '@nestjs/common';

import { ProjectsPortsModule } from '../projects/projects-ports.module.js';
import { CustomFieldsPortsModule } from '../custom-fields/custom-fields-ports.module.js';
import { WorkflowsPortsModule } from '../workflows/workflows-ports.module.js';
import { CorrespondencePortsModule } from '../correspondence/correspondence-ports.module.js';
import { ORG_STRUCTURE_READER } from '../../core/ports/org-structure.port.js';
import { OrgStructureProvider } from '../../core/ports/org-structure.provider.js';
import { USER_PROFILE_READER } from '../../core/ports/user-profile.port.js';
import { UserProfileProvider } from '../../core/ports/user-profile.provider.js';
import { TaskDeciders } from './access/task-deciders.service.js';
import { TaskDeciderRecipients } from './access/task-decider-recipients.service.js';
import { TaskDecidersRepository } from './access/task-deciders.repository.js';
import { ViewerResolver } from './access/task-visibility.js';
import { RelationsRepository } from './activity/relations.repository.js';
import { ResultsRepository } from './activity/results.repository.js';
import { ChecklistRepository } from './checklist/checklist.repository.js';
import { TaskAttachmentsRepository } from './attachments/task-attachments.repository.js';
import { TaskCreatePolicy } from './tasks/task-create.policy.js';
import { TaskCreationScope } from './tasks/task-creation-scope.service.js';
import { TaskHoldersRepository } from './holders/task-holders.repository.js';
import { TaskHoldersService } from './holders/task-holders.service.js';
import { TaskStepCreator } from './workflow/task-step-creator.js';
import { RecordOriginsRepository } from './workflow/record-origins.repository.js';
import { CUSTOM_FIELD_VALUES_READER } from './ports/custom-field-values.port.js';
import { TaskCustomFieldValuesProvider } from './ports/custom-field-values.provider.js';
import { TASK_CHAT_READER } from './ports/task-chat-reader.port.js';
import { TaskChatReaderProvider } from './ports/task-chat-reader.provider.js';
import { TASK_PROJECT_READER } from './ports/task-project-reader.port.js';
import { ProjectStaffingProvider } from './ports/project-staffing.provider.js';
import { TaskProjectReaderProvider } from './ports/task-project-reader.provider.js';
import { TASK_REF_READER } from './ports/task-ref-reader.port.js';
import { TaskRefReaderProvider } from './ports/task-ref-reader.provider.js';
import { TASK_DEADLINE_READER } from './ports/task-deadline-reader.port.js';
import { TaskDeadlineReaderProvider } from './ports/task-deadline-reader.provider.js';
import { TASK_ORIGIN_READER } from './ports/task-origin-reader.port.js';
import { TaskOriginReaderProvider } from './ports/task-origin-reader.provider.js';
import { TASK_VIEWER_READER } from './ports/task-viewer.port.js';
import { TaskViewerProvider } from './ports/task-viewer.provider.js';
import { TaskSearchSourceProvider } from './ports/task-search-source.provider.js';
import { TASK_FORMULA_VALUES } from './ports/task-formula-values.port.js';
import { TaskFormulaValuesProvider } from './ports/task-formula-values.provider.js';
import { TASK_LIST_EXPORT_SOURCE } from '../views/list-export-source.port.js';
import { TaskListExportSource } from './ports/task-list-export-source.provider.js';
import { TaskDtoMapper } from './tasks/task-dto.mapper.js';
import { TasksExtRepository } from './tasks/tasks-ext.repository.js';
import { TasksQueryRepository } from './tasks/tasks-query.repository.js';
import { TasksRepository } from './tasks/tasks.repository.js';
import { TaskNumberHostProvider } from './ports/number-host.provider.js';
import { WORKFLOW_PRESS_ROUNDS_READER } from '../workflows/ports/workflow-press-rounds.port.js';
import { WorkflowPressRoundsProvider } from './ports/workflow-press-rounds.provider.js';
import { WORKFLOW_TASK_CREATOR } from '../../core/ports/workflow-step-target.port.js';

/**
 * Порты задач (ADR-0012): тонкий модуль экспорта read-портов чужим модулям
 * (chat — беседа задачи, #252; custom-fields — значения атрибутов для окна
 * удаления, #431) — единственная допустимая форма межмодульного импорта;
 * доменные сервисы задач наружу не экспортируются.
 *
 * Исключение по форме, не по сути — write-порт `WORKFLOW_TASK_CREATOR`
 * (#436): шаг «Создать задачи по шаблону» создаёт задачу от имени системы,
 * и его реализация (`TaskStepCreator`) живёт здесь же, потому что «Процессы»
 * получают порты задач только из этого модуля. Создание идёт тем же ядром,
 * что обычная дверь (`tasks/task-create.tx.ts`), а не копией.
 */
@Module({
  imports: [
    forwardRef(() => ProjectsPortsModule),
    forwardRef(() => CustomFieldsPortsModule),
    // Цикл портов разорван forwardRef: «Процессы» берут у задач
    // WORKFLOW_TASK_CREATOR (#436), а задачи — движок и каталог «Процессов».
    forwardRef(() => WorkflowsPortsModule),
    // Замок письма для шага «для каждой записи» (#1109): порт корреспонденции.
    forwardRef(() => CorrespondencePortsModule),
  ],
  providers: [
    OrgStructureProvider,
    { provide: ORG_STRUCTURE_READER, useClass: OrgStructureProvider },
    UserProfileProvider,
    { provide: USER_PROFILE_READER, useClass: UserProfileProvider },
    ViewerResolver,
    // Публикация маршрута (#434, #463): открытые раунды сбора блокируют правку
    // коллективной кнопки; раунды и записи читает хост категории `task`.
    WorkflowPressRoundsProvider,
    { provide: WORKFLOW_PRESS_ROUNDS_READER, useExisting: WorkflowPressRoundsProvider },
    TaskDecidersRepository,
    TaskDeciderRecipients,
    TaskDeciders,
    TasksQueryRepository,
    TasksRepository,
    // Ext-выгрузка задач (#435): строки CSV — тот же ext-конвейер списков.
    TaskDtoMapper,
    TasksExtRepository,
    TaskListExportSource,
    { provide: TASK_LIST_EXPORT_SOURCE, useExisting: TaskListExportSource },
    // Носитель номеров «задача» (#630): DiscoveryService.
    TaskNumberHostProvider,
    TaskAttachmentsRepository,
    TaskChatReaderProvider,
    { provide: TASK_CHAT_READER, useClass: TaskChatReaderProvider },
    TaskCustomFieldValuesProvider,
    { provide: CUSTOM_FIELD_VALUES_READER, useClass: TaskCustomFieldValuesProvider },
    TaskProjectReaderProvider,
    { provide: TASK_PROJECT_READER, useClass: TaskProjectReaderProvider },
    ProjectStaffingProvider,
    TaskRefReaderProvider,
    { provide: TASK_REF_READER, useExisting: TaskRefReaderProvider },
    { provide: TASK_DEADLINE_READER, useClass: TaskDeadlineReaderProvider },
    // Задачи, созданные из записи (#463): письмо читает связь «поручение ←
    // письмо» из record_origins только портом (I3), видимость — та же, что у
    // карточки/списков задач.
    TaskOriginReaderProvider,
    { provide: TASK_ORIGIN_READER, useExisting: TaskOriginReaderProvider },
    // Наборы видимости задач для pre-filter поиска (#952): те же ветви,
    // что visibleTasksWhere, без доступа search к таблицам задач.
    TaskViewerProvider,
    { provide: TASK_VIEWER_READER, useExisting: TaskViewerProvider },
    // Источник поисковой проекции «задача» (#952): маркер searchSourceType,
    // сбор — DiscoveryService ядра search.
    TaskSearchSourceProvider,
    // Задачи как источники формул (#632, Р7): значения, системные поля,
    // выборки связанных — только через порт (I3).
    TaskFormulaValuesProvider,
    { provide: TASK_FORMULA_VALUES, useExisting: TaskFormulaValuesProvider },
    // Создатель задач для шагов кнопок и правил (#436): создание от имени
    // системы тем же ядром, что обычная дверь (task-create.tx.ts), плюс
    // происхождение в record_origins. Провайдер живёт здесь, а не в
    // TasksModule: «Процессы» получают порты задач только из этого модуля
    // (ADR-0012), а доменные сервисы задачи для шага — те же писатели.
    ChecklistRepository,
    RelationsRepository,
    RecordOriginsRepository,
    // Текущий итог задачи (#463): снимок итога поручения для блока сообщения
    // шага читается портом через репозиторий модуля (I5).
    ResultsRepository,
    TaskCreatePolicy,
    TaskCreationScope,
    TaskHoldersRepository,
    TaskHoldersService,
    TaskStepCreator,
    { provide: WORKFLOW_TASK_CREATOR, useExisting: TaskStepCreator },
  ],
  exports: [
    TASK_LIST_EXPORT_SOURCE,
    TASK_CHAT_READER,
    CUSTOM_FIELD_VALUES_READER,
    TASK_PROJECT_READER,
    TASK_REF_READER,
    TASK_DEADLINE_READER,
    TASK_ORIGIN_READER,
    TASK_VIEWER_READER,
    TASK_FORMULA_VALUES,
    WORKFLOW_PRESS_ROUNDS_READER,
    // Шаг «Создать задачи по шаблону» (#436): исполнитель шагов «Процессов»
    // инжектит токен, реализация — модуль задач.
    WORKFLOW_TASK_CREATOR,
  ],
})
export class TasksPortsModule {}
