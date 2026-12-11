# Живые пробы: каркас, паттерны, ловушки

Проба — одноразовый mjs-скрипт в `.live-stack/` (gitignored), гоняется против
`:4173` песочницы headless-Chromium. Запуск: `node .live-stack/<name>.mjs`.

## Каркас (копировать целиком)

```js
import { createRequire } from 'node:module';
const require = createRequire(new URL('../tests/e2e/package.json', import.meta.url));
const { chromium } = require('@playwright/test');
const BASE = 'http://127.0.0.1:4173';
const results = [];
const rep = (name, ok, extra = '') => {
  results.push(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? ' — ' + extra : ''}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await chromium.launch();
try {
  // ... сценарий: логины, действия, замеры, rep() на каждое утверждение
  const failed = results.filter((ok) => !ok).length;
  console.log(`ИТОГ: ${results.length - failed}/${results.length} PASS`);
} finally {
  await browser.close();
}
```

## Логин

**UI (нужна страница):** `getByLabel('Рабочая почта')` / `getByLabel('Пароль')` → кнопка «Войти» → `waitForURL(/home/)`. Креды — `night-a@nodus.local` / `night-b@nodus.local` (или CI-пользователи e2e); пароли — `tests/e2e/e2e-users.json` (единый источник сред, #247; в TS-спеках — `import { NIGHT_A } from '../e2e-users.js'`).

**REST (нужны только API-вызовы):** `POST /api/v1/auth/login {email,password}` → `body.accessToken`. Токен SPA живёт ТОЛЬКО в памяти стора (не localStorage!) — из скрипта в страницу его не подсунуть, ходи с `authorization: Bearer <token>` из node-fetch.

## Навигация

- SPA-роуты — `history.pushState` + `popstate` в evaluate (роутер TanStack): `/chat`, `/chat/$conversationId`, `/home`.
- Reload на :5173 убивает сессию — там пробы живого НЕ гоняем вообще; на :4173 сессия cookie — живёт.
- Ожидания — по состоянию (`locator.waitFor`, `waitForURL`, наличие `[data-slot=…]`), сон `sleep()` — только на WS-догонку (1.5–2.5с), не вместо ожиданий.
- **Обрыв сети ≠ CDP-offline** (#248): `Network.emulateNetworkConditions {offline:true}` ПОДВЕШИВАЕТ fetch навсегда (запрос не отклоняется — мутация не завершается ни успехом, ни ошибкой; воспроизведено 07.10). Отказ как при реальной потере сети — перехват `context.route(url, route => route.abort('internetdisconnected'))` с флагом; латентность канала при этом честно эмулируется CDP `latency` (мс на каждый ход).

## API-вызовы из пробы (node-fetch + Bearer)

- **Idempotency-Key обязателен на POST** (иначе 400): генерируй `probe-<номер>` на вызов.
- **Ключ уникален за ПРОГОН** (суффикс `Date.now()` всего запуска): интерсептор идемпотентности кэширует ответы в Redis — повторный ключ между прогонами отдаст ФАНТОМНЫЙ ответ первого прогона (репро #186 02.10: «создание группы — 404» при живом коде и свежем стеке).
- **НЕ слать null-поля**: zod-схемы ожидают string/array или отсутствие — `{stickerId: null}` падает VALIDATION_FAILED. Строй тело из заданного.
- Полезные маршруты: `GET /chat/conversations?limit=100` (поле типа — `type`, НЕ kind; канал = `project_channel`); `POST /chat/conversations` `{type:'project_channel', title, memberIds}` (создатель = owner, post = member); `POST /chat/conversations/:id/messages` `{text, attachmentIds:[]}` (+`stickerId`); `POST …/messages/:id/reactions` `{emoji}` (toggle); `GET /chat/stickers/packs`.
- 4xx не молчать: логируй статус+тело (`[api ${status}] …`) — «тихий» фейл превращает пробу в ложные PASS (критерий `gap<=32` и так «зелёный» на пустой ленте: сначала ДОБЕЙСЯ переполнения контента, потом меряй «у низа»).

## Двухпользовательские сценарии

Два контекста ОДНОГО браузера: `ctxA/ctxB = browser.newContext()` → по странице на пользователя. Классика: A у низа ленты, B шлёт → у A догон; B реагирует → у A низ стоит. Замеры скролла — по `[data-slot="message-scroller-viewport"]`: `gap = scrollHeight - scrollTop - clientHeight`.

## Селекторы и замеры

- Стабильные: `data-slot` (наши слоты), `data-message-id`, `data-message-key` (= clientMessageId, #243: селект/рамка/диапазоны живут по нему — id записи у оптимистичного темпа меняется на серверный; пробам, трогающими выделение, целиться в key и дедупить по нему), `getByLabel`/`getByRole` с РУССКИМИ лейблами из `packages/contracts` i18n. CSS-классы Tailwind — только для геометрии, не для поиска.
- Дизайн-px = фактические ÷ 1.25 (ui-scale): `gap-y-1.5` (6dp) → 7.5 фактических; `pt-[6px]` → 6+1 бордер. Пороги сравнения ±1.5–2.5px.
- Пиксельные сканы (геометрия текста/иконок): element screenshot dpr=3, белый-строк-скан с ИНСЕТОМ 6px от края (по периметру ореол — без инсета врёт «0/0»).
- **1-frame визуальный рассинхрон слоёв (DOM-цифры врут, глазом виден отрыв):** `getBoundingClientRect()` измеряет layout-коробку элемента, но не видит отставание на кадр у декоративных SVG/Canvas-слоёв на асинхронном `ResizeObserver → setState` (урок #1241: DOM показывал `752.3 px` без сдвига, а хвостик `BubbleOutline` прыгал вверх/вниз). Если владелец видит визуальный артефакт при чистых DOM-замерах — снимай реальные кадры компоновщика через CDP `Page.startScreencast` (`everyNthFrame: 1`, полный Chromium `channel: 'chromium'` с GPU, немедленный `Page.screencastFrameAck`, контактный лист кадров; Exa: `zenn.dev/maruhana/articles/headless-chrome-screencast-latency`, `sekin.in`), а не крути повторные DOM-замеры.
- Скриншоты-артефакты: `.live-stack/shots/<имя>.png` — для отчёта себе; владельцу — живой взгляд на :4173/:5173, не скриншоты вместо приёмки.

## Агент без ключа провайдера: сценарный OpenAI-совместимый сервер

Проверка агентного контура (реплики/вызовы/финал в SSE, история, UI) не требует живого провайдера и VPN: проба поднимает `node:http` на `127.0.0.1:4998`, отвечает на `POST /v1/chat/completions` потоком SSE (`data: {...choices[0].delta...}`, `tool_calls` с `finish_reason: "tool_calls"`, в конце `usage` и `data: [DONE]`) по сценарию из истории запроса (`messages.slice(lastUser).filter(role === 'tool').length` — номер шага), а провайдер заводится в настройках песочницы REST-ом: `PUT /api/v1/settings/ai` с `providers: [{ baseUrl: 'http://127.0.0.1:4998/v1', apiKey, models: [{ id }] }]`, вторым PUT — `defaultProviderId/defaultModelId`. Имена инструментов бери из `tools[].function.name` запроса. После пробы верни настройки (`providers: []`) и убери диалог. Механизм проверен на #1422: весь путь «реплика → вызов → реплика → вызов → ответ» детерминирован и виден в БД и ленте.

## Бюджет и дисциплина

- **1–2 пробы на фикс** (вердикт владельца 01.10): гипотеза → прогон → гейты → владельцу. Не понял с двух прогонов → СТОП-кран: логирование/вопрос, не серия слепых итераций.
- Каждая проба самодостаточна: создаёт свои данные (маркер «Проба …» в названиях) и, если сценарий повторяем, чистит их; после упавшей пробы — удалить полусозданное перед повтором.
- Канва вывода: только PASS/FAIL + числа (gap/st/px) — читается владельцем и в комментарии issue.

## Очистка данных пробы

- Свои сущности: `DELETE FROM … WHERE title LIKE 'Проба <issue>%'` в nodus_night (это песочница — чистота нужна для повторяемости, не для безопасности).
- Карманный полный резет — DROP DATABASE nodus_night + `pnpm live-stack up` (см. references/live-stack.md).
