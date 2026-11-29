import { describe, expect, it } from 'vitest';
import { ui } from '@nodus/contracts';

import { messageTaskDescription } from './message-task-description.js';

const URL = 'http://localhost:5173/chat/a0000000-0000-4000-8000-000000000003?message=b1';

describe('messageTaskDescription (#863)', () => {
  it('в поле — шапка и цитата, без длинного URL', () => {
    const description = messageTaskDescription('Проверить узел\nподробности', URL);

    expect(description).toBe(
      `${ui.chat.toTaskDescriptionHeader}\n\n> Проверить узел\n> подробности`,
    );
    expect(description).not.toContain(URL);
  });

  it('длинный текст обрезается с запасом под ссылку: поле и ссылка вместе ≤ 5000', () => {
    const text = Array.from({ length: 500 }, (_, i) => `строка ${i} ${'x'.repeat(20)}`).join('\n');
    const description = messageTaskDescription(text, URL);

    expect(
      description.length + `\n\n${ui.chat.toTaskSourceLink} ${URL}`.length,
    ).toBeLessThanOrEqual(5000);
    expect(description.startsWith(ui.chat.toTaskDescriptionHeader)).toBe(true);
    expect(description).toContain('…');
  });
});
