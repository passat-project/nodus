import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { classifyCiChanges, isCodeFile } from './ci-changes.mjs';

describe('ci-changes (#1218)', () => {
  it('docs-only PR пропускает все кодовые джобы', () => {
    const res = classifyCiChanges([
      'docs/product/roadmap.md',
      'README.md',
      '.gitignore',
      '.agents/agents/code-reviewer.md',
      '.zcode/agents/reviewer.md',
    ]);
    assert.deepEqual(res, {
      code: false,
      data: false,
      web: false,
      api: false,
      gateway: false,
      packages: false,
      scripts: false,
      compose: false,
      e2e: false,
      e2e_formulas: false,
      prettier_full: false,
      has_coverage: false,
    });
  });

  it('data-only PR (только JSON «Что нового» + docs) направляется в полосу data', () => {
    const res = classifyCiChanges([
      'apps/web/src/features/whats-new/releases/0.23.0.json',
      'docs/product/roadmap.md',
    ]);
    assert.equal(res.code, false);
    assert.equal(res.data, true);
    assert.equal(res.web, false);
    assert.equal(res.has_coverage, false);
  });

  it('web-only PR запускает web и E2E, но пропускает api, gateway и packages', () => {
    const res = classifyCiChanges(['apps/web/src/features/kb/pages/kb-page.tsx']);
    assert.equal(res.code, true);
    assert.equal(res.web, true);
    assert.equal(res.api, false);
    assert.equal(res.gateway, false);
    assert.equal(res.packages, false);
    assert.equal(res.scripts, false);
    assert.equal(res.e2e, true);
    assert.equal(res.e2e_formulas, true);
    assert.equal(res.prettier_full, false);
    assert.equal(res.has_coverage, true);
  });

  it('packages/ui PR затрагивает web и E2E, но не api/gateway', () => {
    const res = classifyCiChanges(['packages/ui/src/components/button.tsx']);
    assert.equal(res.web, true);
    assert.equal(res.api, false);
    assert.equal(res.gateway, false);
    assert.equal(res.e2e, true);
    assert.equal(res.has_coverage, true);
  });

  it('api-only PR запускает api и E2E, но пропускает web, gateway и packages', () => {
    const res = classifyCiChanges(['apps/api/src/modules/kb/kb.service.ts']);
    assert.equal(res.code, true);
    assert.equal(res.web, false);
    assert.equal(res.api, true);
    assert.equal(res.gateway, false);
    assert.equal(res.packages, false);
    assert.equal(res.e2e, true);
    assert.equal(res.e2e_formulas, true);
    assert.equal(res.has_coverage, true);
  });

  it('gateway-only PR запускает gateway и E2E, но пропускает web и api', () => {
    const res = classifyCiChanges(['apps/gateway/src/gateway-server.ts']);
    assert.equal(res.code, true);
    assert.equal(res.gateway, true);
    assert.equal(res.web, false);
    assert.equal(res.api, false);
    assert.equal(res.packages, false);
    assert.equal(res.e2e, true);
    assert.equal(res.has_coverage, true);
  });

  it('правка packages/contracts затрагивает всех потребителей (packages, web, api, gateway, E2E)', () => {
    const res = classifyCiChanges(['packages/contracts/src/kb.ts']);
    assert.equal(res.packages, true);
    assert.equal(res.web, true);
    assert.equal(res.api, true);
    assert.equal(res.gateway, true);
    assert.equal(res.e2e, true);
    assert.equal(res.e2e_formulas, true);
    assert.equal(res.prettier_full, false);
  });

  it('правка packages/formula-engine затрагивает packages, web, api и E2E, но не gateway', () => {
    const res = classifyCiChanges(['packages/formula-engine/src/engine.ts']);
    assert.equal(res.packages, true);
    assert.equal(res.web, true);
    assert.equal(res.api, true);
    assert.equal(res.gateway, false);
    assert.equal(res.e2e, true);
    assert.equal(res.e2e_formulas, true);
  });

  it('scripts-only PR не гоняет тяжёлые тесты приложений и E2E', () => {
    const res = classifyCiChanges(['scripts/prod-smoke.mjs']);
    assert.equal(res.code, true);
    assert.equal(res.scripts, true);
    assert.equal(res.web, false);
    assert.equal(res.api, false);
    assert.equal(res.gateway, false);
    assert.equal(res.packages, false);
    assert.equal(res.e2e, false);
    assert.equal(res.e2e_formulas, false);
    assert.equal(res.has_coverage, false);
  });

  it('правка scripts/night-users.mjs включает e2e_formulas', () => {
    const res = classifyCiChanges(['scripts/night-users.mjs']);
    assert.equal(res.scripts, true);
    assert.equal(res.e2e_formulas, true);
    assert.equal(res.e2e, false);
  });

  it('правка tests/e2e/e2e-users.json включает E2E и scripts', () => {
    const res = classifyCiChanges(['tests/e2e/e2e-users.json']);
    assert.equal(res.e2e, true);
    assert.equal(res.e2e_formulas, true);
    assert.equal(res.scripts, true);
    assert.equal(res.web, false);
    assert.equal(res.api, false);
  });

  it('корневые файлы, CI-конфиги и packages/config включают fail-safe полный прогон', () => {
    for (const file of [
      'package.json',
      'pnpm-lock.yaml',
      'turbo.json',
      '.github/workflows/ci.yml',
      'packages/config/eslint/index.mjs',
      'apps/unknown-new-app/src/index.ts',
    ]) {
      const res = classifyCiChanges([file]);
      assert.equal(res.web, true, `${file} должен включать web`);
      assert.equal(res.api, true, `${file} должен включать api`);
      assert.equal(res.gateway, true, `${file} должен включать gateway`);
      assert.equal(res.packages, true, `${file} должен включать packages`);
      assert.equal(res.e2e, true, `${file} должен включать e2e`);
      assert.equal(res.prettier_full, true, `${file} должен включать prettier_full`);
    }
  });

  it('push в main с кодом всегда запускает полный прогон, но пропускает compose-check без compose-правок (#1245)', () => {
    const res = classifyCiChanges(['apps/web/src/features/kb/pages/kb-page.tsx'], {
      eventName: 'push',
    });
    assert.equal(res.code, true);
    assert.equal(res.web, true);
    assert.equal(res.api, true);
    assert.equal(res.gateway, true);
    assert.equal(res.packages, true);
    assert.equal(res.prettier_full, true);
    assert.equal(res.compose, false);

    const resCompose = classifyCiChanges(['docker-compose.yml'], { eventName: 'push' });
    assert.equal(resCompose.compose, true);
  });

  it('push в main только с релизным JSON остаётся на быстрой полосе data (#412)', () => {
    const res = classifyCiChanges(['apps/web/src/features/whats-new/releases/0.23.0.json'], {
      eventName: 'push',
    });
    assert.equal(res.code, false);
    assert.equal(res.data, true);
  });

  it('schedule всегда запускает полный прогон даже при пустом диффе (#317)', () => {
    const res = classifyCiChanges([], { eventName: 'schedule' });
    assert.equal(res.code, true);
    assert.equal(res.api, true);
    assert.equal(res.web, true);
    assert.equal(res.prettier_full, true);
  });

  it('isCodeFile корректно отличает код от документации', () => {
    assert.equal(isCodeFile('docs/adr/0001.md'), false);
    assert.equal(isCodeFile('apps/web/src/app.tsx'), true);
    assert.equal(isCodeFile('apps/web/src/features/whats-new/releases/0.22.0.json'), false);
    assert.equal(isCodeFile('apps/web/src/features/whats-new/releases/sub/bad.json'), true);
  });

  it('смешанный PR с JSON «Что нового» и кодом вне web включает web-unit для releases.test.ts (#412)', () => {
    const res = classifyCiChanges([
      'apps/web/src/features/whats-new/releases/0.23.0.json',
      'apps/api/src/modules/kb/kb.service.ts',
    ]);
    assert.equal(res.code, true);
    assert.equal(res.data, true);
    assert.equal(res.api, true);
    assert.equal(res.web, true);
    assert.equal(res.has_coverage, true);
  });

  it('вложенный .prettierrc/.prettierignore включает полный прогон prettier', () => {
    const res1 = classifyCiChanges(['apps/web/.prettierrc.json']);
    assert.equal(res1.prettier_full, true);
    assert.equal(res1.web, true);

    const res2 = classifyCiChanges(['apps/api/.prettierignore']);
    assert.equal(res2.prettier_full, true);
    assert.equal(res2.api, true);
  });

  it('файл с хвостовым пробелом не маскируется под .md после нормализации', () => {
    const res = classifyCiChanges(['apps/api/src/foo.md ']);
    assert.equal(res.code, true);
    assert.equal(res.api, true);
    assert.equal(res.compose, false);
  });

  it('правки docker-compose/infra/.env.example включают compose и scripts, не трогая тесты приложений (#1245)', () => {
    for (const file of [
      'docker-compose.yml',
      'compose.prod.yaml',
      'infra/nginx/web.conf',
      '.env.example',
    ]) {
      const res = classifyCiChanges([file]);
      assert.equal(res.code, true, `${file}: code`);
      assert.equal(res.compose, true, `${file}: compose`);
      assert.equal(res.scripts, true, `${file}: scripts`);
      assert.equal(res.web, false, `${file}: web`);
      assert.equal(res.api, false, `${file}: api`);
      assert.equal(res.e2e, false, `${file}: e2e`);
      assert.equal(res.has_coverage, false, `${file}: has_coverage`);
    }
  });

  it('правка Dockerfile* внутри приложения включает и слой приложения, и compose (#1245)', () => {
    for (const file of ['apps/api/Dockerfile', 'apps/api/Dockerfile-dev']) {
      const res = classifyCiChanges([file]);
      assert.equal(res.api, true);
      assert.equal(res.compose, true);
      assert.equal(res.web, false);
    }
  });

  it('правка scripts/check-compose.mjs и scripts/prod-deploy*.mjs включает compose (#1245)', () => {
    for (const file of [
      'scripts/check-compose.mjs',
      'scripts/lib/check-compose.mjs',
      'scripts/prod-deploy.mjs',
      'scripts/prod-deploy-rollback.mjs',
    ]) {
      const res = classifyCiChanges([file]);
      assert.equal(res.scripts, true, `${file}: scripts`);
      assert.equal(res.compose, true, `${file}: compose`);
      assert.equal(res.api, false, `${file}: api`);
    }
  });
});
