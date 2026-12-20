// Тесты смока прода `scripts/prod-smoke.mjs` (#1348):
// проверяют сквозную проверку `${base}/api/v1/health` (ловит 502 на связке
// Caddy → nginx → api даже при живом прямом `--api`), работу флагов `--no-api`,
// `--allow-no-desktop`, `--desktop-version`, форматирование и парсинг аргументов.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { buildSmokeArgs } from './prod-deploy.mjs';
import { formatTable, parseArgs, runProdSmoke } from '../prod-smoke.mjs';

/** Создаёт минимальный объект HTTP-ответа для мок-fetch в тестах смока. */
function makeResponse({ status = 200, headers = {}, json = null, text = '', bodyBytes = 0 } = {}) {
  const map = new Map(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  return {
    status,
    headers: {
      get: (name) => map.get(name.toLowerCase()) ?? null,
    },
    text: async () => text,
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
  const API = 'http://127.0.0.1:3001';
  const INSTALLER = `${BASE}/desktop/releases/1.0.27/Nodus_1.0.27_x64-setup.exe`;
  const MAIN_HTML =
    '<!doctype html><html><head><title>Nodus</title></head><body><div id="root"></div></body></html>';
  const SOCKET_IO_URL = `${BASE}/socket.io/?EIO=4&transport=polling`;

  it('зелёный прогон: проверяет главную с SPA-маркером, публичный и прямой /api/v1/health/ready, socket.io и оболочку', async () => {
    const fetchImpl = createMockFetch({
      [BASE]: makeResponse({
        status: 200,
        headers: { 'content-type': 'text/html; charset=utf-8' },
        text: MAIN_HTML,
      }),
      [`${BASE}/api/v1/health/ready`]: makeResponse({ status: 200, json: { status: 'ok' } }),
      [`${API}/api/v1/health/ready`]: makeResponse({ status: 200, json: { status: 'ok' } }),
      [SOCKET_IO_URL]: makeResponse({
        status: 200,
        text: '0{"sid":"abc123","upgrades":["websocket"]}',
      }),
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
        ['публичный api: health/ready', true],
        ['прямой api: health/ready', true],
        ['публичный ws: socket.io', true],
        ['манифест оболочки', true],
        ['манифест: NSIS-URL', true],
        ['установщик скачивается', true],
      ],
    );
    const table = formatTable(report.base, report.results);
    assert.ok(table.includes('итог: всё зелёное'));
  });

  it('ловит 502 Bad Gateway на публичном ${base}/api/v1/health/ready даже при зелёном прямом --api', async () => {
    const fetchImpl = createMockFetch({
      [BASE]: makeResponse({
        status: 200,
        headers: { 'content-type': 'text/html' },
        text: MAIN_HTML,
      }),
      [`${BASE}/api/v1/health/ready`]: makeResponse({
        status: 502,
        json: new SyntaxError('Unexpected token < in JSON'),
      }),
      [`${API}/api/v1/health/ready`]: makeResponse({ status: 200, json: { status: 'ok' } }),
      [SOCKET_IO_URL]: makeResponse({ status: 200, text: '0{"sid":"abc"}' }),
      [`${BASE}/desktop/latest.json`]: makeResponse({ status: 404 }),
    });

    const report = await runProdSmoke({
      base: BASE,
      api: API,
      allowNoDesktop: true,
      fetchImpl,
    });

    assert.equal(report.ok, false);
    const pubHealth = report.results.find((r) => r.name === 'публичный api: health/ready');
    const directHealth = report.results.find((r) => r.name === 'прямой api: health/ready');
    assert.equal(pubHealth?.ok, false);
    assert.match(pubHealth?.detail ?? '', /HTTP 502/);
    assert.equal(directHealth?.ok, true);
    assert.ok(formatTable(report.base, report.results).includes('ПРОВАЛ'));
  });

  it('при --no-api пропускает прямой health/ready, но всё равно проверяет публичный и socket.io', async () => {
    const fetchImpl = createMockFetch({
      [BASE]: makeResponse({
        status: 200,
        headers: { 'content-type': 'text/html' },
        text: MAIN_HTML,
      }),
      [`${BASE}/api/v1/health/ready`]: makeResponse({ status: 502 }),
      [SOCKET_IO_URL]: makeResponse({ status: 200, text: '0{"sid":"abc"}' }),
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
      report.results.some((r) => r.name === 'прямой api: health/ready'),
      false,
      'прямой api: health/ready не должен дергаться при checkApi=false',
    );
    const pubHealth = report.results.find((r) => r.name === 'публичный api: health/ready');
    assert.equal(pubHealth?.ok, false);
  });

  it('фиксирует сетевую ошибку при недоступном публичном api: health/ready без падения процесса', async () => {
    const fetchImpl = createMockFetch({
      [BASE]: makeResponse({
        status: 200,
        headers: { 'content-type': 'text/html' },
        text: MAIN_HTML,
      }),
      [`${BASE}/api/v1/health/ready`]: new Error('fetch failed'),
      [SOCKET_IO_URL]: makeResponse({ status: 200, text: '0{"sid":"abc"}' }),
      [`${BASE}/desktop/latest.json`]: makeResponse({ status: 404 }),
    });

    const report = await runProdSmoke({
      base: BASE,
      checkApi: false,
      allowNoDesktop: true,
      fetchImpl,
    });

    assert.equal(report.ok, false);
    const pubHealth = report.results.find((r) => r.name === 'публичный api: health/ready');
    assert.equal(pubHealth?.ok, false);
    assert.match(pubHealth?.detail ?? '', /fetch failed/);
  });

  it('отклоняет пустой base, чужую HTML-страницу без SPA-маркера и чужой origin/http в NSIS-URL (W17-26)', async () => {
    await assert.rejects(() => runProdSmoke({ base: '' }), /не задан базовый URL/);

    const fetchImpl = createMockFetch({
      [BASE]: makeResponse({
        status: 200,
        headers: { 'content-type': 'text/html' },
        text: '<html><body>Error 1033 Cloudflare Tunnel</body></html>',
      }),
      [`${BASE}/api/v1/health/ready`]: makeResponse({ status: 200, json: { status: 'ok' } }),
      [SOCKET_IO_URL]: makeResponse({ status: 502, text: 'Bad Gateway' }),
      [`${BASE}/desktop/latest.json`]: makeResponse({
        status: 200,
        json: {
          version: '1.0.27',
          platforms: { 'windows-x86_64-nsis': { url: 'http://evil.example/setup.exe' } },
        },
      }),
    });

    const report = await runProdSmoke({
      base: BASE,
      checkApi: false,
      fetchImpl,
    });
    assert.equal(report.ok, false);
    assert.equal(report.results.find((r) => r.name === 'главная страница')?.ok, false);
    assert.equal(report.results.find((r) => r.name === 'публичный ws: socket.io')?.ok, false);
    assert.equal(report.results.find((r) => r.name === 'манифест: NSIS-URL')?.ok, false);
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

  it('buildSmokeArgs берёт URL по приоритету CLI → NODUS_PUBLIC_URL → APP_PUBLIC_URL → NODUS_DOMAIN и падает без них (W17-26)', () => {
    assert.deepEqual(
      buildSmokeArgs({
        smokePath: '/srv/nodus/kit/v1/prod-smoke.mjs',
        smokeBase: 'https://cli.example.by',
        envPublicUrl: 'https://pub.example.by',
        envApiPort: '3011',
        allowNoDesktop: true,
      }),
      [
        '/srv/nodus/kit/v1/prod-smoke.mjs',
        '--base',
        'https://cli.example.by',
        '--api',
        'http://127.0.0.1:3011',
        '--allow-no-desktop',
      ],
    );
    assert.deepEqual(
      buildSmokeArgs({
        smokePath: '/srv/nodus/kit/v1/prod-smoke.mjs',
        envAppPublicUrl: 'https://app.example.by',
      }),
      [
        '/srv/nodus/kit/v1/prod-smoke.mjs',
        '--base',
        'https://app.example.by',
        '--api',
        'http://127.0.0.1:3001',
      ],
    );
    assert.deepEqual(
      buildSmokeArgs({
        smokePath: '/srv/nodus/kit/v1/prod-smoke.mjs',
        envDomain: 'nodus.passatproekt.by',
      }),
      [
        '/srv/nodus/kit/v1/prod-smoke.mjs',
        '--base',
        'https://nodus.passatproekt.by',
        '--api',
        'http://127.0.0.1:3001',
      ],
    );
    assert.throws(
      () => buildSmokeArgs({ smokePath: '/srv/nodus/kit/v1/prod-smoke.mjs' }),
      /не задан публичный URL/,
    );
  });
});
