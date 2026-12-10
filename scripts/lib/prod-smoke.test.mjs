// Тесты смока прода `scripts/prod-smoke.mjs` (#1348):
// проверяют сквозную проверку `${base}/api/v1/health` (ловит 502 на связке
// Caddy → nginx → api даже при живом прямом `--api`), работу флагов `--no-api`,
// `--allow-no-desktop`, `--desktop-version`, форматирование и парсинг аргументов.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { formatTable, parseArgs, runProdSmoke } from '../prod-smoke.mjs';

/** Создаёт минимальный объект HTTP-ответа для мок-fetch в тестах смока. */
function makeResponse({ status = 200, headers = {}, json = null, bodyBytes = 0 } = {}) {
  const map = new Map(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  return {
    status,
    headers: {
      get: (name) => map.get(name.toLowerCase()) ?? null,
    },
    json: async () => {
      if (json instanceof Error) throw json;
      return json;
    },
    arrayBuffer: async () => new ArrayBuffer(bodyBytes),
  };
}

/** Собирает роутер мок-ответов по URL для прогонов `runProdSmoke`. */
function createMockFetch(routes) {
  return async (url) => {
    const handler = routes[url];
    if (!handler) throw new Error(`unexpected URL: ${url}`);
    if (handler instanceof Error) throw handler;
    return handler;
  };
}

describe('scripts/prod-smoke.mjs (#1348)', () => {
  const BASE = 'https://portal.example.test';
  const API = 'http://localhost:3001';
  const INSTALLER = `${BASE}/desktop/releases/1.0.27/Nodus_1.0.27_x64-setup.exe`;

  it('зелёный прогон: проверяет главную, публичный и прямой /api/v1/health и оболочку', async () => {
    const fetchImpl = createMockFetch({
      [BASE]: makeResponse({
        status: 200,
        headers: { 'content-type': 'text/html; charset=utf-8' },
      }),
      [`${BASE}/api/v1/health`]: makeResponse({ status: 200, json: { status: 'ok' } }),
      [`${API}/api/v1/health`]: makeResponse({ status: 200, json: { status: 'ok' } }),
      [`${BASE}/desktop/latest.json`]: makeResponse({
        status: 200,
        json: {
          version: '1.0.27',
          platforms: { 'windows-x86_64-nsis': { url: INSTALLER } },
        },
      }),
      [INSTALLER]: makeResponse({ status: 200, bodyBytes: 2048 }),
    });

    const report = await runProdSmoke({
      base: `${BASE}/`,
      api: `${API}/`,
      expectedVersion: '1.0.27',
      fetchImpl,
      minInstallerBytes: 1024,
    });

    assert.equal(report.ok, true);
    assert.deepEqual(
      report.results.map((r) => [r.name, r.ok]),
      [
        ['главная страница', true],
        ['публичный api: health', true],
        ['прямой api: health', true],
        ['манифест оболочки', true],
        ['манифест: NSIS-URL', true],
        ['установщик скачивается', true],
      ],
    );
    const table = formatTable(report.base, report.results);
    assert.ok(table.includes('итог: всё зелёное'));
  });

  it('ловит 502 Bad Gateway на публичном ${base}/api/v1/health даже при зелёном прямом --api', async () => {
    const fetchImpl = createMockFetch({
      [BASE]: makeResponse({ status: 200, headers: { 'content-type': 'text/html' } }),
      [`${BASE}/api/v1/health`]: makeResponse({
        status: 502,
        json: new SyntaxError('Unexpected token < in JSON'),
      }),
      [`${API}/api/v1/health`]: makeResponse({ status: 200, json: { status: 'ok' } }),
      [`${BASE}/desktop/latest.json`]: makeResponse({ status: 404 }),
    });

    const report = await runProdSmoke({
      base: BASE,
      api: API,
      allowNoDesktop: true,
      fetchImpl,
    });

    assert.equal(report.ok, false);
    const pubHealth = report.results.find((r) => r.name === 'публичный api: health');
    const directHealth = report.results.find((r) => r.name === 'прямой api: health');
    assert.equal(pubHealth?.ok, false);
    assert.match(pubHealth?.detail ?? '', /HTTP 502/);
    assert.equal(directHealth?.ok, true);
    assert.ok(formatTable(report.base, report.results).includes('ПРОВАЛ'));
  });

  it('при --no-api пропускает прямой health, но всё равно проверяет публичный ${base}/api/v1/health', async () => {
    const fetchImpl = createMockFetch({
      [BASE]: makeResponse({ status: 200, headers: { 'content-type': 'text/html' } }),
      [`${BASE}/api/v1/health`]: makeResponse({ status: 502 }),
      [`${BASE}/desktop/latest.json`]: makeResponse({ status: 404 }),
    });

    const report = await runProdSmoke({
      base: BASE,
      api: API,
      checkApi: false,
      allowNoDesktop: true,
      fetchImpl,
    });

    assert.equal(report.ok, false);
    assert.equal(
      report.results.some((r) => r.name === 'прямой api: health'),
      false,
      'прямой api: health не должен дергаться при checkApi=false',
    );
    const pubHealth = report.results.find((r) => r.name === 'публичный api: health');
    assert.equal(pubHealth?.ok, false);
  });

  it('фиксирует сетевую ошибку при недоступном публичном api: health без падения процесса', async () => {
    const fetchImpl = createMockFetch({
      [BASE]: makeResponse({ status: 200, headers: { 'content-type': 'text/html' } }),
      [`${BASE}/api/v1/health`]: new Error('fetch failed'),
      [`${BASE}/desktop/latest.json`]: makeResponse({ status: 404 }),
    });

    const report = await runProdSmoke({
      base: BASE,
      checkApi: false,
      allowNoDesktop: true,
      fetchImpl,
    });

    assert.equal(report.ok, false);
    const pubHealth = report.results.find((r) => r.name === 'публичный api: health');
    assert.equal(pubHealth?.ok, false);
    assert.match(pubHealth?.detail ?? '', /fetch failed/);
  });

  it('parseArgs корректно разбирает kebab-case флаги и булевые опции', () => {
    const parsed = parseArgs([
      '--base',
      'https://portal.example.test',
      '--no-api',
      '--desktop-version',
      '1.0.28',
      '--allow-no-desktop',
    ]);
    assert.deepEqual(parsed, {
      base: 'https://portal.example.test',
      noApi: true,
      desktopVersion: '1.0.28',
      allowNoDesktop: true,
    });
  });
});
