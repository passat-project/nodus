/// <reference types="vitest/config" />
import { resolveLocalMaxWorkers } from '@nodus/config/test-env';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv } from 'vite';

// WASM-декодеры pdf.js (JBIG2/CCITT сканов, #617): раздача /pdfjs-wasm/ в dev
// и эмит в dist при build — без них pdfjs-dist 6.x молча не декодирует сканы.
import { pdfjsWasmAssets } from './vite-pdfjs-wasm.js';

/**
 * Стартовый пакет — ОДИН файл (#1051). Автоматическое разбиение Vite 8
 * (Rolldown) кладёт каждый модуль, общий для входа и отложенного чанка, в
 * отдельный мелкий чанк: на вход шли 112 файлов. По обычному HTTP (без https)
 * браузер тянет их по шесть за круг — вход с сессией занимал 19 кругов.
 * Известное следствие модели Rolldown (RFC #10693 «Reduce small common chunks»;
 * GitLab на тех же настройках мерил 143–305 стартовых запросов).
 *
 * Группа — по встроенному тегу `$initial`: «модуль статически импортирован
 * точкой входа или лежит в цепочке её зависимостей». В группе ровно те модули,
 * что и раньше грузились на вход; отложенные чанки берут общее из неё и по-прежнему
 * качаются только по надобности. `includeDependenciesRecursively: false` обязателен:
 * иначе группа присоединяет и ОТЛОЖЕННЫЕ зависимости входа — так в стартовый файл
 * утекала библиотека моков (msw подключена из api-client отложенным импортом,
 * а хендлерами — статическим), +300 КБ кода тестовой инфраструктуры.
 */
const START_CHUNK: { name: string; tags: '$initial'[]; includeDependenciesRecursively: boolean } = {
  name: 'app',
  tags: ['$initial'],
  includeDependenciesRecursively: false,
};
// Версия портала (#1038): define __PORTAL_VERSION__ + /version.json в корне
// dev и dist — по файлу открытая вкладка детектит редеплой (фича portal-update).
import { portalVersionAssets } from './vite-portal-version.js';
// Автономный dev-вход песочницы live-stack (/#1886, строго serve + loopback).
import { sandboxLoginAssets } from './vite-sandbox-login.js';

// API и WebSocket проксируются на того же origin:
// dev — прокси Vite, preview (e2e в CI) — тот же прокси, docker — прокси nginx (infra/nginx/web.conf).
// Цель /api-прокси: NODUS_API_DEV_TARGET из корневого .env — живой api для
// dev-приёмки (например, локальный инстанс ветки на :3011); по умолчанию —
// NODUS_API_PORT (docker-стек, 3001). Цель /socket.io (#104): симметрично —
// NODUS_GATEWAY_DEV_TARGET (dev-gateway ветки, например :3012), иначе хост-порт
// docker-gateway (NODUS_GATEWAY_PORT, 3002).
export default defineConfig(({ command, mode }) => {
  const env = loadEnv(mode, '../../', '');
  const apiTarget = env.NODUS_API_DEV_TARGET ?? `http://localhost:${env.NODUS_API_PORT ?? 3001}`;
  const gatewayTarget =
    env.NODUS_GATEWAY_DEV_TARGET ?? `http://localhost:${env.NODUS_GATEWAY_PORT ?? 3002}`;
  // ONLYOFFICE (#138): браузер грузит редактор с тех же корневых путей DS,
  // что и прод-nginx (infra/nginx/web.conf). Цель — хост-порт documentserver
  // (NODUS_OFFICE_PORT, 3013) или явный NODUS_OFFICE_DEV_TARGET.
  const officeTarget =
    env.NODUS_OFFICE_DEV_TARGET ?? `http://localhost:${env.NODUS_OFFICE_PORT ?? 3013}`;
  // МОКИ — ТОЛЬКО dev-сервер (command === 'serve' вне тестов): любой
  // `vite build` (турбо-гейт, CI, live-stack, ручной) и ЛЮБОЙ тестовый
  // прогон (mode === 'test') вшивают VITE_API_MOCK='false'.
  // Иначе гейт-сборка затирала non-mock dist песочницы, MSW стартовал на
  // preview и его service worker съедал мутации до сети (инцидент #171,
  // 04.10; gotchas «Изоляция песочницы»), а локальные тесты зависели от
  // значения моков в корневом .env (AUD-033, #866).
  const forceNoMocks = command === 'build' || mode === 'test';
  const define = forceNoMocks
    ? {
        'import.meta.env.VITE_API_MOCK': JSON.stringify('false'),
        ...(command === 'build'
          ? {
              // Dev-галерея дизайн-системы (#257): флаг статичный ('1'/'0'),
              // чтобы выражение в router.tsx свернулось и маршрут с чанком
              // вырезались из прод-бандла. Включает его ТОЛЬКО сборка песочницы
              // (`scripts/live-stack.mjs`, preview `:4173`): владелец смотрит
              // страницу там; прод-CI/docker флаг не выставляет. Читаем
              // process.env, а не .env: значение из файла не должно утечь в прод.
              'import.meta.env.VITE_SANDBOX_DEV_UI': JSON.stringify(
                process.env.VITE_SANDBOX_DEV_UI?.trim() === '1' ? '1' : '0',
              ),
            }
          : {}),
      }
    : undefined;
  const proxy: Record<string, { target: string; changeOrigin?: boolean; ws?: boolean }> = {
    '/api': {
      target: apiTarget,
      changeOrigin: true,
    },
    '/socket.io': {
      target: gatewayTarget,
      ws: true,
    },
  };
  // Ключ с ^ — RegExp (докам vite): проксируются строго браузерные пути DS
  // (синхронно с infra/nginx/web.conf, #1709); служебные S2S-пути закрыты.
  const officePaths = String.raw`^/([0-9]+\.[0-9]+\.[0-9]+-[0-9a-f]+/)?(web-apps|sdkjs|sdkjs-plugins|fonts|dictionaries|cache|doc|document_editor_service_worker\.js|meta/formats)(/|$)`;
  proxy[officePaths] = {
    target: officeTarget,
    // БЕЗ changeOrigin: Host остаётся браузерным — DS строит ссылки на
    // подготовленные файлы (Editor.bin, колбэки) от увиденного хоста;
    // подменённый хост = кросс-origin и ERR_FAILED (репро #138).
    ws: true,
  };
  // Локальный бюджет воркеров Vitest (#1986): 4 по умолчанию, чтобы параллельные
  // сессии не забивали все потоки CPU; в CI без лимита.
  const localMaxWorkers = resolveLocalMaxWorkers();
  return {
    // VITE_*-флаги (VITE_API_MOCK) лежат в корневом .env рядом с docker-переменными.
    envDir: '../../',
    define,
    plugins: [
      tailwindcss(),
      react(),
      pdfjsWasmAssets(),
      portalVersionAssets(),
      sandboxLoginAssets(apiTarget),
    ],
    build: {
      rolldownOptions: { output: { codeSplitting: { groups: [START_CHUNK] } } },
    },
    // #533: компонентные jsdom-тесты под параллельным `turbo test` (api+web+
    // contracts одновременно) упирались в дефолтные 5 с — notification-reader
    // изолированно идёт ~3 с. 15 с — потолок на холодный старт под нагрузкой,
    // а не оправдание медленным ассертам (Vitest: testTimeout default 5000).
    test: {
      ...(localMaxWorkers !== undefined ? { maxWorkers: localMaxWorkers } : {}),
      testTimeout: 15_000,
      // Покрытие (#593): пороги — храповик на замерах 03.11.2026, ниже — CI красный.
      // Моки MSW — dev-инфраструктура, не продуктовый рантайм: из покрытия исключены.
      coverage: {
        provider: 'v8',
        // vite-pdfjs-wasm.ts / vite-portal-version.ts — плагины в корне
        // пакета, вне src/**: без явного include не попадают в lcov, и CI
        // diff-coverage считает их 0% при живом тесте (PR #624).
        include: [
          'src/**/*.{ts,tsx}',
          'vite-pdfjs-wasm.ts',
          'vite-portal-version.ts',
          'vite-sandbox-login.ts',
        ],
        exclude: [
          'src/**/*.test.{ts,tsx}',
          'src/**/*.d.ts',
          'src/**/mocks/**',
          'src/main.tsx',
          'src/app/msw-browser.ts',
          'src/app/mocks-handlers.ts',
        ],
        reporter: ['text-summary', 'json-summary', 'lcov'],
        thresholds: {
          statements: 34,
          branches: 29,
          functions: 27,
          lines: 34,
        },
      },
    },
    server: {
      port: Number(env.NODUS_WEB_DEV_PORT ?? 5173),
      // Канон одного dev-сервера (#91): без strictPort vite тихо уезжает на
      // соседний порт, и владелец с агентами сидят на разных инстансах.
      strictPort: true,
      proxy,
    },
    preview: {
      port: Number(env.NODUS_WEB_PREVIEW_PORT ?? 4173),
      strictPort: true,
      proxy,
    },
  };
});
