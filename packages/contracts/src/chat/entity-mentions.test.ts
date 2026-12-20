import { describe, expect, it } from 'vitest';

import { ENTITY_MENTION_LIMITS, extractEntityMentions } from './entity-mentions.js';

const TASK_A = '11111111-1111-4111-8111-111111111111';
const LETTER_B = '22222222-2222-4222-8222-222222222222';
const PROJECT_C = '33333333-3333-4333-8333-333333333333';
const NODE_D = '44444444-4444-4444-8444-444444444444';

describe('extractEntityMentions', () => {
  it('извлекает portal:// и ?cards= для всех 4 видов и дедуплицирует с сохранением порядка', () => {
    const text = [
      `См. задачу portal://task/${TASK_A}, а также письмо`,
      `https://nodus.by/correspondence?cards=letter:${LETTER_B},project:${PROJECT_C}.`,
      `Папка: portal://project_node/${NODE_D}) и повтор portal://task/${TASK_A.toUpperCase()}`,
    ].join(' ');

    expect(extractEntityMentions(text)).toEqual([
      { entityKind: 'task', entityId: TASK_A },
      { entityKind: 'letter', entityId: LETTER_B },
      { entityKind: 'project', entityId: PROJECT_C },
      { entityKind: 'project_node', entityId: NODE_D },
    ]);
  });

  it('игнорирует ссылки внутри fenced и inline блоков кода', () => {
    const text = [
      `Код \`portal://task/${TASK_A}\` не считается.`,
      '```ts',
      `const url = "https://nodus.by/projects?cards=project:${PROJECT_C}";`,
      '```',
      `Реальная ссылка: portal://project_node/${NODE_D}`,
    ].join('\n');

    expect(extractEntityMentions(text)).toEqual([{ entityKind: 'project_node', entityId: NODE_D }]);
  });

  it('игнорирует неподдерживаемые виды сущностей и невалидные ID', () => {
    const text = `portal://kb_page/${TASK_A} portal://task/not-a-uuid https://nodus.by/?cards=user:${LETTER_B}`;
    expect(extractEntityMentions(text)).toEqual([]);
  });

  it('ограничивает результат капом maxPerMessage (50)', () => {
    const tokens = Array.from({ length: 65 }, (_, i) => {
      const suffix = String(i + 1).padStart(12, '0');
      return `portal://task/11111111-1111-4111-8111-${suffix}`;
    }).join(' ');

    const extracted = extractEntityMentions(tokens);
    expect(extracted).toHaveLength(ENTITY_MENTION_LIMITS.maxPerMessage);
    expect(extracted[0]?.entityId).toBe('11111111-1111-4111-8111-000000000001');
    expect(extracted[49]?.entityId).toBe('11111111-1111-4111-8111-000000000050');
  });

  it('работает за линейное время O(N) на длинных повторяющихся URL, portal:// и пунктуации (W16-34)', () => {
    const longPunct = `https://nodus.by/?cards=${'.'.repeat(40_000)}x`;
    const repeatedHttp = `${'https://'.repeat(5_000)} cards=task:${TASK_A}`;
    const manyHttpWithTailCards = `${'http://a '.repeat(11_000)}cards=`;
    const manyHttpWithTailPortal = `${'http://x '.repeat(20_000)}portal://task/${TASK_A}`;
    const interleaved = `${'http://portal://'.repeat(2_000)}portal://letter/${LETTER_B}`;
    const started = performance.now();
    expect(extractEntityMentions(longPunct)).toEqual([]);
    expect(extractEntityMentions(repeatedHttp)).toEqual([]);
    expect(extractEntityMentions(manyHttpWithTailCards)).toEqual([]);
    expect(extractEntityMentions(manyHttpWithTailPortal)).toEqual([
      { entityKind: 'task', entityId: TASK_A },
    ]);
    expect(extractEntityMentions(interleaved)).toEqual([
      { entityKind: 'letter', entityId: LETTER_B },
    ]);
    expect(performance.now() - started).toBeLessThan(200);
  });
});
