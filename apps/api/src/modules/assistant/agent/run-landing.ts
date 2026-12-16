import type { PinoLogger } from 'nestjs-pino';

import type { ResolvedProvider } from '../providers/ai-settings.service.js';
import type { LlmMessage } from '../providers/llm-provider.port.js';
import type { LandingReason } from './loop-guard.js';
import { streamModelStep } from './model-step.js';
import type { ActiveRun } from './run-failure.js';
import { landingPrompt } from './run-routing.js';

/** Мягкая посадка в конце лимита шагов/времени (#1562), вынесена по I5 (#1489). */
export async function runLandingStep(input: {
  runId: string;
  sessionId: string;
  reason: LandingReason;
  executedSteps: number;
  messages: LlmMessage[];
  resolved: ResolvedProvider;
  active: ActiveRun;
  logger: PinoLogger;
  onTextDelta: (delta: string) => void;
  onReasoningDelta: (delta: string) => void;
  onUsage: (usage: {
    inputTokens: number | null;
    outputTokens: number | null;
    cachedInputTokens?: number | null;
  }) => void;
}): Promise<{ stepText: string; requestMessages: LlmMessage[] }> {
  input.logger.info(
    {
      runId: input.runId,
      sessionId: input.sessionId,
      reason: input.reason,
      executedSteps: input.executedSteps,
    },
    'Assistant run entering graceful landing',
  );
  input.messages.push({ role: 'user', content: landingPrompt(input.reason) });
  const requestMessages = [...input.messages];
  const outcome = await streamModelStep({
    runId: input.runId,
    sessionId: input.sessionId,
    resolved: input.resolved,
    messages: input.messages,
    tools: [],
    step: input.executedSteps,
    active: input.active,
    logger: input.logger,
    onTextDelta: input.onTextDelta,
    onReasoningDelta: input.onReasoningDelta,
    onUsage: input.onUsage,
  });
  return { stepText: outcome.stepText, requestMessages };
}
