import { hotTools } from '../tools/catalog.js';
import type { AssistantToolDefinition } from '../tools/tool-definition.js';
import type { LandingReason } from './loop-guard.js';

/**
 * Фиксированное ядро инструментов прогона (#1386) и служебный текст продолжения (#916).
 *
 * После отказа от отдельного LLM-диспетчера (`routeTools`) массив `tools[]` в запросах к
 * модели строится ОДИН РАЗ и остаётся побайтово неизменным на протяжении всей сессии:
 * - базовое read-only/search ядро (`hot: true`), включая стабильно отсортированные `hot` MCP;
 * - `tools.search` (гибридный семантический поиск по всему каталогу 95+ инструментов);
 * - `tools.call` (вызов найденных редких/write-инструментов без мутации `tools[]`).
 */

/** Идентификатор инструмента семантического поиска по каталогу действий. */
export const SEARCH_TOOL_ID = 'tools.search';

/** Идентификатор универсального диспетчера вызова найденных инструментов (KV-cache friendly). */
export const CALL_TOOL_ID = 'tools.call';

/**
 * Фиксированный детерминированный список определений инструментов для массива `tools[]`:
 * сначала встроенные `hot` (порядок `ALL_TOOLS`), затем `tools.search` и `tools.call`,
 * затем внешние `hot` MCP-инструменты, отсортированные по `id` для стабильности префикса KV-cache.
 */
export function fixedCoreTools(
  catalog: readonly AssistantToolDefinition[],
): AssistantToolDefinition[] {
  const hot = hotTools(catalog);
  const builtinHot = hot.filter((tool) => tool.module !== 'ext');
  const externalHot = hot
    .filter((tool) => tool.module === 'ext')
    .sort((a, b) => a.id.localeCompare(b.id));
  const result: AssistantToolDefinition[] = [...builtinHot];
  const seen = new Set(result.map((tool) => tool.id));

  for (const metaId of [SEARCH_TOOL_ID, CALL_TOOL_ID]) {
    if (seen.has(metaId)) continue;
    const meta = catalog.find((tool) => tool.id === metaId);
    if (meta) {
      result.push(meta);
      seen.add(meta.id);
    }
  }
  for (const ext of externalHot) {
    if (!seen.has(ext.id)) {
      result.push(ext);
      seen.add(ext.id);
    }
  }
  return result;
}

/** Множество id инструментов фиксированного базового набора (`hot` + `tools.search` + `tools.call`). */
export function initialActiveToolIds(catalog: readonly AssistantToolDefinition[]): Set<string> {
  return new Set(fixedCoreTools(catalog).map((tool) => tool.id));
}

/** Служебный вопрос прогона-продолжения (#916): модель отвечает итогом. */
export function continuationPrompt(continuation: {
  ofMessageId: string;
  pendingCards: number;
}): string {
  const lines = [
    'Служебное уведомление (это не сообщение сотрудника): сотрудник принял решения по карточкам действий — сводка решений выше, в блоке assistant_actions.',
    'Подведи короткий итог (2–4 строки): что выполнено, что отменено и что не удалось (с причиной по коду). Если логичен следующий шаг — предложи его и сразу подготовь карточку.',
    'Не повторяй выполненные действия, не переспрашивай уже решённое и не утверждай, что ждущие карточки уже сделаны.',
  ];
  if (continuation.pendingCards > 0) {
    lines.push(
      `Ещё ${continuation.pendingCards} карточек этой пачки ждут решения — они остаются в ленте. Не считай их выполненными и не готовь их повторно.`,
    );
  }
  return lines.join('\n');
}

/** Служебная инструкция для «мягкой посадки» при исчерпании шагов, времени, бюджета или при зацикливании (#1562, #1855). */
export function landingPrompt(reason: LandingReason): string {
  const cause =
    reason === 'auth_expired'
      ? 'Сессия авторизации сотрудника истекла во время выполнения запроса, поэтому новые вызовы инструментов портала недоступны.'
      : reason === 'token_budget'
        ? 'Достигнут бюджет объёма анализа для одного ответа.'
        : reason === 'loop'
          ? 'Повторные однотипные вызовы инструментов остановлены, так как новых данных не появляется.'
          : reason === 'time_budget'
            ? 'Время выполнения одного ответа подходит к концу.'
            : 'Достигнут предел шагов исследования в одном ответе.';
  const extra =
    reason === 'auth_expired'
      ? ' Коротко перечисли уже собранные факты и попроси сотрудника повторить запрос (сессия обновится автоматически).'
      : ' Сразу напиши сотруднику понятный итоговый ответ на основе уже собранных выше фактов: перечисли проверенное и сделай выводы, а если чего-то не успел дочитать — честно скажи, что осталось проверить и как уточнить следующим вопросом.';
  return [
    `Служебное уведомление (это не сообщение сотрудника): ${cause}`,
    `Вызовы инструментов на этом шаге отключены — НЕ вызывай никаких инструментов.${extra}`,
  ].join('\n');
}
