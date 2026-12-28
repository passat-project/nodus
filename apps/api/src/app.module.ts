import { Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { AiSearchModule } from './core/ai-search/ai-search.module.js';
import { AuditModule } from './core/audit/audit.module.js';
import { CryptoModule } from './core/crypto/crypto.module.js';
import { DashboardEngineModule } from './core/dashboard/dashboard-engine.module.js';
import { DatabaseModule } from './core/database/database.module.js';
import { DomainExceptionFilter } from './core/errors/domain-exception.filter.js';
import { EventsModule } from './core/events/events.module.js';
import { FeatureFlagsModule } from './core/feature-flags/feature-flags.module.js';
import { FeatureFlagGuard } from './core/guards/feature-flag.guard.js';
import { PermissionGuard } from './core/guards/permission.guard.js';
import { AuditInterceptor } from './core/interceptors/audit.interceptor.js';
import { ClientTabInterceptor } from './core/interceptors/client-tab.interceptor.js';
import { IdempotencyInterceptor } from './core/interceptors/idempotency.interceptor.js';
import { LoggingModule } from './core/logging/logging.module.js';
import { CoreMailModule } from './core/mail/core-mail.module.js';
import { ObservabilityModule } from './core/observability/observability.module.js';
import { OcrModule } from './core/ocr/ocr.module.js';
import { RedisModule } from './core/redis/redis.module.js';
import { SttModule } from './core/stt/stt.module.js';
import { HealthModule } from './health/health.module.js';
import { AuthModule } from './modules/auth/auth.module.js';
import { JwtAuthGuard } from './modules/auth/jwt-auth.guard.js';
import { AssistantModule } from './modules/assistant/assistant.module.js';
import { ChatFileAccessModule } from './modules/chat/file-access/chat-file-access.module.js';
import { ChatModule } from './modules/chat/chat.module.js';
import { CorrespondenceModule } from './modules/correspondence/correspondence.module.js';
import { AbsencesModule } from './modules/absences/absences.module.js';
import { CalendarModule } from './modules/calendar/calendar.module.js';
import { CrmModule } from './modules/crm/crm.module.js';
import { CustomFieldsModule } from './modules/custom-fields/custom-fields.module.js';
import { DictionariesModule } from './modules/dictionaries/dictionaries.module.js';
import { DirectoryModule } from './modules/directory/directory.module.js';
import { FilesModule } from './modules/files/files.module.js';
import { KbFileAccessModule } from './modules/kb/kb-file-access.module.js';
import { KbModule } from './modules/kb/kb.module.js';
import { NotificationsModule } from './modules/notifications/notifications.module.js';
import { PreferencesModule } from './modules/preferences/preferences.module.js';
import { PortalSettingsModule } from './modules/portal-settings/portal-settings.module.js';
import { ProjectsModule } from './modules/projects/projects.module.js';
import { RegistriesModule } from './modules/registries/registries.module.js';
import { ReportsFileAccessModule } from './modules/reports/reports-file-access.module.js';
import { ReportsModule } from './modules/reports/reports.module.js';
import { SearchModule } from './modules/search/search.module.js';
import { DesktopModule } from './modules/desktop/desktop.module.js';
import { ViewsModule } from './modules/views/views.module.js';
import { HomeModule } from './modules/home/home.module.js';
import { TasksModule } from './modules/tasks/tasks.module.js';
import { WorkflowsModule } from './modules/workflows/workflows.module.js';

@Module({
  imports: [
    LoggingModule,
    ObservabilityModule,
    DatabaseModule,
    RedisModule,
    SttModule,
    OcrModule,
    AiSearchModule,
    CoreMailModule,
    CryptoModule,
    EventsModule,
    FeatureFlagsModule,
    DashboardEngineModule,
    AuditModule,
    HealthModule,
    AuthModule,
    // ИИ-агент (#889, ADR-0043/0044): за флагом `assistant` и правом
    // `assistant.use`; инструменты — вызовы API портала от имени сотрудника.
    AssistantModule,
    FilesModule,
    ChatModule,
    // Права chat на файлы для движка просмотра (#138, I13): @Global-мост
    // Права файлов — реестр FileAccessRegistry (files) находит контрибьютора
    // по маркеру fileAccessContext; ChatFileAccessModule — после ChatModule.
    ChatFileAccessModule,
    DirectoryModule,
    // Справочники (#54): бизнес-списки как данные (I15), модуль ядра.
    DictionariesModule,
    // CRM (#460, ADR-0033): контрагенты и контактные лица — master-данные,
    // на которые ссылаются письма (#55) и проекты (#52); за флагом `crm`.
    CrmModule,
    AbsencesModule,
    CalendarModule,
    CorrespondenceModule,
    // Реестр кастомных атрибутов (#431, ADR-0029): ядро без флага —
    // атрибуты нужны карточкам, фильтрам и окнам переходов задач.
    CustomFieldsModule,
    // Уведомления (#100): журнал + ярусы; читает состав бесед read-портом
    // чата (ChatPortsModule внутри), подписан на события chat.*.
    NotificationsModule,
    // Личные настройки интерфейса (#745): навигация и раскладка карточек
    // сотрудника; ядро без флага — нужны каждой карточке.
    PreferencesModule,
    // Настройки портала (#558, эпик #869): файловые серверы; ядро без флага.
    PortalSettingsModule,
    // Отчёты и корпоративная BI-платформа (#1466, эпик #40, ADR-0058): за флагом `reports`.
    ReportsModule,
    ReportsFileAccessModule,
    // Проекты (#52, ADR-0030): проект-договор и «темы», двухрежимное
    // участие, типы, портфели, настройки портала; за флагом `projects`.
    ProjectsModule,
    // «Процессы» (#428, ADR-0024): типы процессов, маршруты, редактор,
    // публикация, общий движок; ядро — фичефлага нет (I10).
    WorkflowsModule,
    // Задачи (#37): самостоятельные задачи; движок маршрутов — в workflows,
    // задачи подключаются адаптером сущности (ADR-0024).
    TasksModule,
    // База знаний (#1208, ADR-0059): корпоративные и проектные базы, дерево,
    // Markdown-статьи, вложения и поисковый источник `kb_page`; за флагом `kb`.
    KbModule,
    KbFileAccessModule,
    // Поиск по порталу (#952): проекция search_documents и единое окно;
    // ядро — фичефлага нет (I10); источники — провайдеры модулей (P2).
    SearchModule,
    // Десктоп-оболочка (#254): публичный конфиг для тонкого клиента.
    DesktopModule,
    // Виды списков и выгрузка CSV (#435): платформенная механика, ядро.
    ViewsModule,
    // Реестры (#636, ADR-0037 п.9, ADR-0042 п.8–10): операционные таблицы и
    // справочники со своими строками, правами per-registry и счётчиками.
    RegistriesModule,
    // Главная и `HomeWidgetCacheInvalidatorHandler` — последним в списке импортов,
    // чтобы сброс кэша BI-виджетов выполнялся ПОСЛЕ доменных сбросов кэшей прав и контекстов.
    HomeModule,
  ],
  providers: [
    { provide: APP_FILTER, useClass: DomainExceptionFilter },
    // Порядок guard-ов: аутентификация (401) → права (403) → фичефлаг (404).
    { provide: APP_GUARD, useExisting: JwtAuthGuard },
    { provide: APP_GUARD, useClass: PermissionGuard },
    { provide: APP_GUARD, useClass: FeatureFlagGuard },
    // Порядок интерсепторов: контекст вкладки самый внешний (ALS до конца запроса),
    // идемпотентность перед аудитом (replay не плодит аудит), аудит внутренний.
    { provide: APP_INTERCEPTOR, useClass: ClientTabInterceptor },
    { provide: APP_INTERCEPTOR, useClass: IdempotencyInterceptor },
    { provide: APP_INTERCEPTOR, useClass: AuditInterceptor },
  ],
})
export class AppModule {}
