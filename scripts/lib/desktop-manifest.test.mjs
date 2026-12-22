// Юнит-тесты разбора аргументов и строгой валидации полей манифеста desktop (W15-20).
import test from 'node:test';
import assert from 'node:assert/strict';

import { parseCliArgs } from '../desktop-manifest.mjs';
import { validateRelease } from './desktop-release.mjs';

test('parseCliArgs сохраняет notes со значением, начинающимся с дефисов (W15-20)', () => {
  const dash = parseCliArgs([
    '--notes=- Исправлен баг\n- Добавлен фильтр',
    '--url-prefix=/desktop/releases/1.0.10/',
    '--out=latest.json',
  ]);
  assert.equal(dash.notes, '- Исправлен баг\n- Добавлен фильтр');
  assert.equal(dash.urlPrefix, '/desktop/releases/1.0.10/');
  assert.equal(dash.out, 'latest.json');

  const doubleDash = parseCliArgs(['--notes=-- заголовок релиза']);
  assert.equal(doubleDash.notes, '-- заголовок релиза');
});

test('validateRelease отвергает нестроковые notes и невалидную pub_date (W15-20)', () => {
  const baseManifest = {
    version: '1.0.10',
    notes: true,
    pub_date: 'not-a-date',
    platforms: {},
  };
  const errors = validateRelease({
    manifest: baseManifest,
    files: new Map(),
    sigs: new Map(),
    pubkeyB64: '',
  });
  assert.ok(errors.some((e) => e.includes('notes')));
  assert.ok(errors.some((e) => e.includes('pub_date')));
});
