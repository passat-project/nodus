import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * Контракт #1722: в Microsoft Edge и десктопном Tauri WebView2 у полей
 * `input[type="password"]` появляется собственный нативный глазик (`::-ms-reveal`)
 * и кнопка очистки (`::-ms-clear`). Рядом с единым переключателем `PasswordInput`
 * это даёт два глазика на странице входа и формах установки пароля. Тест
 * страхует глобальное правило скрытия в `globals.css` от случайного удаления.
 */
const GLOBALS_CSS = fileURLToPath(
  new URL('../../../../../packages/ui/src/styles/globals.css', import.meta.url),
);
const css = readFileSync(GLOBALS_CSS, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

describe('CSS-контракт #1722: нативный глазик Edge/WebView2 скрыт', () => {
  it('globals.css скрывает ::-ms-reveal и ::-ms-clear для input[type="password"]', () => {
    expect(css).toMatch(
      /input\[type=['"]password['"]\]::-ms-reveal\s*,\s*input\[type=['"]password['"]\]::-ms-clear\s*\{\s*display:\s*none;?\s*\}/,
    );
  });
});
