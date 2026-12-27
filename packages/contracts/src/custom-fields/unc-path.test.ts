import { describe, expect, it } from 'vitest';

import { isRevealOnlyUncPath, parseUncPath } from './unc-path.js';

/**
 * Юнит-тесты политики открытия UNC-путей (#1917, W3-08-1):
 * сетевые папки и подпапки (`\\server\share\2026\Объект А`) открываются напрямую
 * кнопкой «Открыть», а файлы с опасными или неизвестными расширениями остаются reveal-only.
 */
describe('unc-path: прямое открытие сетевых папок и allowlist файлов (#1917)', () => {
  it('разрешает прямое открытие сетевых подпапок и безопасных форматов', () => {
    for (const path of [
      '\\\\server\\share',
      '\\\\server\\share\\2026\\Объект А',
      '\\\\server\\share\\2026\\Объект А\\',
      '\\\\server\\share\\file.pdf',
      '\\\\server\\share\\2026\\Проект\\чертёж.dwg',
      '\\\\server\\share\\archive.v1.2\\',
    ]) {
      expect(parseUncPath(path), path).not.toBeNull();
      expect(isRevealOnlyUncPath(path), path).toBe(false);
    }
  });

  it('оставляет опасные исполняемые файлы и файлы с неизвестным расширением только в режиме reveal-only', () => {
    for (const path of [
      '\\\\server\\share\\script.bat',
      '\\\\server\\share\\script.bat\\',
      '\\\\server\\share\\setup.exe',
      '\\\\server\\share\\run.ps1',
      '\\\\server\\share\\install.msi',
      '\\\\server\\share\\archive.v1.2',
      '\\\\server\\share\\archive.zip',
      '\\\\server\\share\\.exe',
      '\\\\server\\share\\.env',
      '\\\\server\\share\\bad.pdf.',
      '\\\\server\\share\\Отчёт.{0AFACED1-E828-11D1-9187-B532F1E9575D}\\',
      '\\\\server\\share\\Отчёт.{0AFACED1-E828-11D1-9187-B532F1E9575D}',
      '\\\\server\\share\\Evil.{0AFACED1-E828-11D1-9187-B532F1E9575D}\\plan.pdf',
      'not-a-unc-path',
    ]) {
      expect(isRevealOnlyUncPath(path), path).toBe(true);
    }
  });
});
