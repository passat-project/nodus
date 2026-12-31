import { expect, test, type Locator, type Page } from '@playwright/test';
import { ADMIN, SECOND } from '../e2e-users.js';

/**
 * Браузерный E2E-страж буфера обмена в композере чата (#2042, #2080):
 * проверяет в настоящем Chromium (реальный `DataTransfer`, `ClipboardEvent('paste')`,
 * отправка на живой API и рендер пузыря `RichTextView`), что:
 * 1) копирование из Microsoft Word Desktop (с `<head><style>` и голым `<span>`) никогда
 *    не вставляет буквальные `<span>...</span>` и не вызывает ложную плашку;
 * 2) стили Word (`bold`/`italic`/синяя ссылка/якорь) и `MsoListParagraph` (`10. ...`)
 *    сохраняются чисто, без `<ol>`, без `a > u` и без `&nbsp;`;
 * 3) Google Docs `<b style="font-weight:normal">` не делает текст жирным;
 * 4) внешний `<ol start="10">` показывает плашку («Оставить списком» / «Только текст») с откатом `Ctrl+Z`;
 * 5) таблица Word/Excel (`<table>` + `<o:p>&nbsp;</o:p>`) вставляется и отправляется чистой таблицей.
 *
 * Требует живой стек (api + gateway + non-mock web). Запуск:
 *   E2E_LIVE_API=1 NODUS_BASE_URL=http://127.0.0.1:4173 npx playwright test specs/chat-composer-clipboard-live.spec.ts
 */

const LIVE = Boolean(process.env.E2E_LIVE_API);
const BASE_URL = process.env.NODUS_BASE_URL ?? 'http://127.0.0.1:4173';
const PEER = SECOND;
const RUN = Date.now().toString(36);
const TITLE = `e2e-clipboard-${RUN}`;

const WORD_HEAD = [
  '<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:w="urn:schemas-microsoft-com:office:word">',
  '<head><style>',
  'p.MsoNormal { margin:0cm; font-size:12.0pt; font-family:"Times New Roman",serif; }',
  'a:link, span.MsoHyperlink { color:#0563C1; text-decoration:underline; }',
  'h1 { font-weight:bold; }',
  '</style></head>',
].join('\n');

test.skip(!LIVE, 'Пропущено: задай E2E_LIVE_API=1 и NODUS_BASE_URL на живую сборку (без моков)');

async function apiLogin(email: string, password: string): Promise<string> {
  const res = await fetch(`${BASE_URL}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'Idempotency-Key': `e2e-clip-${RUN}-${email}` },
    body: JSON.stringify({ email, password }),
  });
  expect(res.status, `login ${email}`).toBe(200);
  const body = (await res.json()) as { accessToken: string };
  expect(body.accessToken).toBeTruthy();
  return body.accessToken;
}

async function loginUi(page: Page, email: string, password: string): Promise<void> {
  await page.goto('/');
  await expect(page).toHaveURL(/\/login$/);
  await page.getByLabel('Рабочая почта').fill(email);
  await page.getByLabel('Пароль').fill(password);
  await page.getByRole('button', { name: 'Войти' }).click();
  await expect(page).toHaveURL(/\/home$/);
}

/** Диспатчит настоящий браузерный `ClipboardEvent('paste')` с `text/html` и `text/plain` в композер. */
async function dispatchPaste(
  composer: Locator,
  payload: { html: string; plain: string },
): Promise<void> {
  await composer.click();
  await composer.evaluate((el, data) => {
    const dt = new DataTransfer();
    if (data.plain) dt.setData('text/plain', data.plain);
    if (data.html) dt.setData('text/html', data.html);
    const event = new ClipboardEvent('paste', {
      clipboardData: dt,
      bubbles: true,
      cancelable: true,
    });
    el.dispatchEvent(event);
  }, payload);
}

/** Очищает содержимое композера через `Ctrl+A` → `Backspace`. */
async function clearComposer(page: Page, composer: Locator): Promise<void> {
  await composer.click();
  await page.keyboard.press('Control+A');
  await page.keyboard.press('Backspace');
}

test.describe('буфер обмена и вставка из Word/Docs/Excel в композере чата (#2080)', () => {
  let adminToken: string;
  let conversationId: string;

  test.beforeAll(async () => {
    adminToken = await apiLogin(ADMIN.email, ADMIN.password);
    const users = await fetch(`${BASE_URL}/api/v1/directory/users?limit=100`, {
      headers: { authorization: `Bearer ${adminToken}` },
    });
    const { items } = (await users.json()) as { items: { id: string; email: string }[] };
    const peer = items.find((u) => u.email === PEER.email);
    expect(peer, 'второй пользователь в справочнике').toBeTruthy();

    const created = await fetch(`${BASE_URL}/api/v1/chat/conversations`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${adminToken}`,
        'Idempotency-Key': `e2e-clip-${RUN}-conv`,
      },
      body: JSON.stringify({ type: 'group', title: TITLE, memberIds: [peer!.id] }),
    });
    expect(created.status).toBe(201);
    conversationId = ((await created.json()) as { id: string }).id;
  });

  test('Word <span>, стили, списки, Google Docs и таблица проходят без сырых тегов до пузыря в ленте', async ({
    browser,
  }) => {
    const context = await browser.newContext();
    const page = await context.newPage();
    await loginUi(page, ADMIN.email, ADMIN.password);
    await page.goto(`/chat/${conversationId}`);

    const composer = page.getByRole('textbox', { name: /Написать сообщение/i });
    await expect(composer).toBeVisible();

    // 1. Точный репро бага #2080: часть обычного абзаца из Word Desktop со <span> и <head><style>.
    const wordText =
      'о продолжительности работы автогидроподъемника при прокладке оптического кабеля на высоте';
    await dispatchPaste(composer, {
      plain: wordText,
      html: `${WORD_HEAD}<body lang=RU><!--StartFragment--><span lang=RU style='font-size:12.0pt;font-family:"Times New Roman",serif'>${wordText}</span><!--EndFragment--></body></html>`,
    });

    await expect(composer).toContainText(wordText);
    const composerText1 = await composer.innerText();
    expect(composerText1).not.toContain('<span>');
    expect(composerText1).not.toContain('</span>');
    await expect(page.getByTestId('rt-paste-bar')).toHaveCount(0);

    // Отправляем сообщение и убеждаемся, что в пузыре ленты нет <span> и </span>.
    await page.keyboard.press('Enter');
    const bubble1 = page.locator('[data-slot="message-text"]', { hasText: wordText }).last();
    await expect(bubble1).toBeVisible();
    const bubble1Text = await bubble1.innerText();
    expect(bubble1Text).not.toContain('<span>');
    expect(bubble1Text).not.toContain('</span>');

    // 2. Word со стилями, синей подчёркнутой ссылкой и якорем-закладкой <a name="..."> + отправка.
    await dispatchPaste(composer, {
      plain: 'Раздел 2: Срочно проверить Портал',
      html: `${WORD_HEAD}<body><!--StartFragment--><p class=MsoNormal><a name="_Toc1">Раздел 2</a>: <span style='font-weight:bold'>Срочно</span> <span style='font-style:italic'>проверить</span> <a href="https://example.com/e2e"><span style='color:#0563C1;text-decoration:underline'>Портал</span></a><o:p>&nbsp;</o:p></p><!--EndFragment--></body></html>`,
    });
    await expect(page.getByTestId('rt-paste-bar')).toBeVisible();
    await expect(composer.locator('strong')).toHaveText('Срочно');
    await expect(composer.locator('em')).toHaveText('проверить');
    await expect(composer.locator('a[href="https://example.com/e2e"]')).toHaveText('Портал');
    await expect(composer.locator('a u')).toHaveCount(0);
    expect(await composer.innerText()).not.toContain('<a>');

    await page.keyboard.press('Enter');
    const bubble2 = page.locator('[data-slot="message-text"]', { hasText: 'Раздел 2:' }).last();
    await expect(bubble2).toBeVisible();
    await expect(bubble2.locator('strong')).toHaveText('Срочно');
    await expect(bubble2.locator('em')).toHaveText('проверить');
    await expect(bubble2.locator('a[href="https://example.com/e2e"]')).toHaveText('Портал');
    await expect(bubble2.locator('a u')).toHaveCount(0);

    // 3. Google Docs обычный текст в <b style="font-weight:normal"> — без жирности и без плашки.
    await dispatchPaste(composer, {
      plain: 'Обычный текст из Google Документов',
      html: '<meta charset="utf-8"><b style="font-weight:normal;" id="docs-internal-guid-1"><span style="font-weight:400;">Обычный текст из Google Документов</span></b>',
    });
    await expect(composer).toContainText('Обычный текст из Google Документов');
    await expect(composer.locator('strong, b')).toHaveCount(0);
    await expect(page.getByTestId('rt-paste-bar')).toHaveCount(0);
    await clearComposer(page, composer);

    // 4. Внешний список <ol start="10"> → разворачивается в строки + плашка («Оставить списком» / Ctrl+Z / «Только текст»).
    await dispatchPaste(composer, {
      plain: '10. 1257-ССР-1\n11. ВОС-1',
      html: '<ol start="10"><li><strong>1257-ССР-1</strong></li><li><em>ВОС-1</em></li></ol>',
    });
    await expect(composer.locator('ol')).toHaveCount(0);
    await expect(composer).toContainText('10. 1257-ССР-1');
    await expect(composer).toContainText('11. ВОС-1');
    await expect(composer.locator('strong')).toHaveText('1257-ССР-1');
    const pasteBar = page.getByTestId('rt-paste-bar');
    await expect(pasteBar).toBeVisible();

    await pasteBar.getByRole('button', { name: 'Оставить списком' }).click();
    await expect(composer.locator('ol[start="10"]')).toHaveCount(1);
    await page.keyboard.press('Control+Z');
    await expect(composer.locator('ol')).toHaveCount(0);
    await clearComposer(page, composer);

    // 5. Таблица из Word/Excel с <o:p>&nbsp;</o:p> вставляется и отправляется чистой таблицей.
    await dispatchPaste(composer, {
      plain: 'Позиция\tСумма\nКабель ОС-2\t120 000',
      html: `${WORD_HEAD}<body><!--StartFragment--><table class=MsoTableGrid><tr><th><p class=MsoNormal><b>Позиция</b><o:p>&nbsp;</o:p></p></th><th><p class=MsoNormal><b>Сумма</b><o:p>&nbsp;</o:p></p></th></tr><tr><td><p class=MsoNormal>Кабель ОС-2<o:p>&nbsp;</o:p></p></td><td><p class=MsoNormal>120 000<o:p>&nbsp;</o:p></p></td></tr></table><!--EndFragment--></body></html>`,
    });
    await expect(composer.locator('table')).toHaveCount(1);
    await expect(composer).toContainText('Кабель ОС-2');
    expect(await composer.innerText()).not.toContain('\u00A0');

    // Внутри ячейки таблицы `Enter` переносит строку (#1702) — отправляем кнопкой «Отправить».
    await page.getByRole('button', { name: 'Отправить' }).click();
    const tableBubble = page
      .locator('[data-slot="message-text"]', { hasText: 'Кабель ОС-2' })
      .last();
    await expect(tableBubble.locator('table')).toHaveCount(1);
    await expect(tableBubble.locator('th')).toHaveCount(2);
    await expect(tableBubble.locator('td')).toHaveCount(2);

    // 6. Копирование отправленного форматированного сообщения через onCopy → вставка обратно в композер.
    // Диспатчим `copy` на внутреннем `<p>` (как в браузере при выделении текста), чтобы событие
    // всплыло до `<div onCopy={handleRichTextCopy}>` внутри `RichTextView`.
    const copiedFromBubble = await bubble2
      .locator('p')
      .first()
      .evaluate((el) => {
        const range = document.createRange();
        range.selectNodeContents(el);
        const sel = window.getSelection()!;
        sel.removeAllRanges();
        sel.addRange(range);
        const dt = new DataTransfer();
        el.dispatchEvent(
          new ClipboardEvent('copy', { clipboardData: dt, bubbles: true, cancelable: true }),
        );
        sel.removeAllRanges();
        return {
          plain: dt.getData('text/plain'),
          html: dt.getData('text/html'),
        };
      });
    expect(copiedFromBubble.html).toContain('data-nodus-rich="1"');
    expect(copiedFromBubble.html).not.toContain('<span>');
    await dispatchPaste(composer, copiedFromBubble);
    await expect(composer.locator('strong')).toHaveText('Срочно');
    await expect(composer.locator('em')).toHaveText('проверить');
    await expect(composer.locator('a[href="https://example.com/e2e"]')).toHaveText('Портал');
    await expect(page.getByTestId('rt-paste-bar')).toHaveCount(0);

    await context.close();
  });
});
