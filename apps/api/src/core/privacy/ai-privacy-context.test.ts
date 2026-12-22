import { describe, expect, it } from 'vitest';

import { AiPrivacyContext } from './ai-privacy-context.js';

/** Тесты AsyncLocalStorage-контекста приватности для облачных прогонов ИИ-ассистента. */
describe('AiPrivacyContext', () => {
  it('по умолчанию возвращает false и изолирует состояние по асинхронным веткам', async () => {
    expect(AiPrivacyContext.shouldExcludeConfidential()).toBe(false);

    const [cloud, local] = await Promise.all([
      AiPrivacyContext.run(true, async () => {
        await new Promise((resolve) => setTimeout(resolve, 10));
        return AiPrivacyContext.shouldExcludeConfidential();
      }),
      AiPrivacyContext.run(false, async () => {
        await new Promise((resolve) => setTimeout(resolve, 5));
        return AiPrivacyContext.shouldExcludeConfidential();
      }),
    ]);

    expect(cloud).toBe(true);
    expect(local).toBe(false);
    expect(AiPrivacyContext.shouldExcludeConfidential()).toBe(false);
  });
});
