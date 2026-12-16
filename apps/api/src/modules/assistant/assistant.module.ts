import { Module } from '@nestjs/common';

import { ROLE_MEMBERSHIP_READER } from '../../core/ports/role-membership.port.js';
import { RoleMembershipProvider } from '../../core/ports/role-membership.provider.js';
import { USER_PROFILE_READER } from '../../core/ports/user-profile.port.js';
import { UserProfileProvider } from '../../core/ports/user-profile.provider.js';
import { AgentRunnerService } from './agent/agent-runner.service.js';
import { AssistantCompactionService } from './agent/compaction.service.js';
import { AssistantContinuationService } from './agent/continuation.service.js';
import { RunCompletionNotifier } from './agent/run-completion.js';
import { AssistantAccessRevokedHandler } from './events/assistant-access-revoked.handler.js';
import { AssistantActionsController } from './assistant-actions.controller.js';
import { AssistantActionsService } from './assistant-actions.service.js';
import { AssistantBatchesController } from './assistant-batches.controller.js';
import { AssistantBatchesService } from './assistant-batches.service.js';
import { AssistantContextRepository } from './assistant-context.repository.js';
import { AssistantMemoryController } from './assistant-memory.controller.js';
import { AssistantMemoryService } from './assistant-memory.service.js';
import { AssistantRepository } from './assistant.repository.js';
import { AssistantRunsController } from './assistant-runs.controller.js';
import { AssistantRunsService } from './assistant-runs.service.js';
import { AssistantSessionsController } from './assistant-sessions.controller.js';
import { AssistantSessionsService } from './assistant-sessions.service.js';
import { AudioDurationProbe } from './voice/audio-duration-probe.js';
import { AssistantVoiceController } from './voice/assistant-voice.controller.js';
import { AssistantVoiceService } from './voice/assistant-voice.service.js';
import { AiSettingsController } from './providers/ai-settings.controller.js';
import { AiSettingsRepository } from './providers/ai-settings.repository.js';
import { AiSettingsService } from './providers/ai-settings.service.js';
import { McpSettingsController } from './mcp/mcp-settings.controller.js';
import { McpSettingsRepository } from './mcp/mcp-settings.repository.js';
import { McpSettingsService } from './mcp/mcp-settings.service.js';
import { RunBusService } from './run-bus.service.js';
import { ToolExecutorService } from './tools/tool-executor.service.js';
import { ToolSemanticSearchService } from './tools/tool-semantic-search.service.js';

/**
 * ИИ-агент портала (#889, ADR-0043/0044): Ф1 — только чтение.
 *
 * Связность: инструмент = вызов API портала от имени сотрудника через
 * Fastify `inject` (его `Authorization`: те же guard-ы, права и валидация).
 * Чужие модули не импортируются (I3/I6) — второй бизнес-логики нет.
 *
 * Флаг `assistant` (I10) + право `assistant.use` (I8) ставятся на
 * контроллеры диалога; настройки провайдеров — право `portal.settings.manage`.
 */
@Module({
  controllers: [
    AssistantSessionsController,
    AssistantRunsController,
    AssistantActionsController,
    AssistantBatchesController,
    AssistantMemoryController,
    AssistantVoiceController,
    AiSettingsController,
    McpSettingsController,
  ],
  providers: [
    UserProfileProvider,
    { provide: USER_PROFILE_READER, useExisting: UserProfileProvider },
    RoleMembershipProvider,
    { provide: ROLE_MEMBERSHIP_READER, useExisting: RoleMembershipProvider },
    AssistantRepository,
    AssistantContextRepository,
    RunBusService,
    AssistantSessionsService,
    AssistantRunsService,
    AssistantActionsService,
    AssistantBatchesService,
    AssistantContinuationService,
    AssistantAccessRevokedHandler,
    RunCompletionNotifier,
    AssistantMemoryService,
    AssistantVoiceService,
    AudioDurationProbe,
    AgentRunnerService,
    AssistantCompactionService,
    ToolExecutorService,
    ToolSemanticSearchService,
    AiSettingsRepository,
    AiSettingsService,
    McpSettingsRepository,
    McpSettingsService,
  ],
})
export class AssistantModule {}
