/**
 * «Музей реальных буферов обмена» (Golden Clipboard Fixtures, #2080):
 * эталонные сырые пары (`text/html` + `text/plain`) из реальных офисных программ,
 * браузеров, мессенджеров и самого Nodus для сквозных инвариантных тестов вставки.
 *
 * Правило на будущее: любой новый баг вставки из внешней программы (1С, AutoCAD,
 * новая версия Word/ONLYOFFICE) сначала добавляется сюда как фикстура.
 */
import { wrapNodusClipboardHtml } from '../rich-text-clipboard.js';
import type { PasteOffer } from '../rich-text-paste.js';

/** Описание одной эталонной фикстуры буфера обмена для сквозной матрицы проверок. */
export interface ClipboardFixture {
  /** Стабильный идентификатор кейса (виден в названии теста). */
  id: string;
  /** Откуда скопирован фрагмент (человекочитаемое описание). */
  source: string;
  /** Сырое содержимое `text/html` буфера обмена (пустая строка — только `text/plain`). */
  html: string;
  /** Сырое содержимое `text/plain` буфера обмена. */
  plain: string;
  /** Ожидаемый тип плашки после вставки (`null` — плашка НЕ должна появляться). */
  expectedOfferKind: PasteOffer['kind'] | null;
  /** Ожидается ли перехват `handleSmartRichPaste` (`false` для родного буфера Nodus и обычного текста). */
  expectIntercepted: boolean;
  /** Ключевые фрагменты текста, которые ОБЯЗАНЫ сохраниться в редакторе и после отправки. */
  mustContainText: readonly string[];
  /** CSS-селекторы смыслового форматирования, которое ОБЯЗАНО выжить в `editor.getHTML()`. */
  mustHaveSelectors?: readonly string[];
  /** CSS-селекторы, которых НЕ ДОЛЖНО быть в `editor.getHTML()` (например, `ol`, `ul`, `strong`). */
  mustNotHaveSelectors?: readonly string[];
}

/** Реалистичная служебная шапка Microsoft Word Desktop (Windows), содержащая `underline`/`bold` в `<style>`. */
const WORD_HEAD = [
  '<html xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:w="urn:schemas-microsoft-com:office:word">',
  '<head><meta http-equiv=Content-Type content="text/html; charset=utf-8">',
  '<meta name=ProgId content=Word.Document>',
  '<style>',
  'p.MsoNormal { margin:0cm; font-size:12.0pt; font-family:"Times New Roman",serif; }',
  'a:link, span.MsoHyperlink { color:#0563C1; text-decoration:underline; }',
  'h1 { font-weight:bold; font-size:16.0pt; }',
  '</style>',
  '<!--[if gte mso 9]><xml><w:WordDocument><w:View>Normal</w:View></w:WordDocument></xml><![endif]-->',
  '</head>',
].join('\n');

/** Полный набор эталонных буферов обмена реальных приложений. */
export const CLIPBOARD_FIXTURES: readonly ClipboardFixture[] = [
  {
    id: 'word_desktop_inline_span_bug_2080',
    source: 'Microsoft Word Desktop: часть обычного абзаца (репро бага <span> #2080)',
    html: `${WORD_HEAD}<body lang=RU><!--StartFragment--><span lang=RU style='font-size:12.0pt;font-family:"Times New Roman",serif'>о продолжительности работы автогидроподъемника применяемого при прокладке оптического кабеля в лотках по технологическим эстакадам на высоте</span><!--EndFragment--></body></html>`,
    plain:
      'о продолжительности работы автогидроподъемника применяемого при прокладке оптического кабеля в лотках по технологическим эстакадам на высоте',
    expectedOfferKind: null,
    expectIntercepted: true,
    mustContainText: ['о продолжительности работы автогидроподъемника', 'эстакадам на высоте'],
    mustNotHaveSelectors: ['strong', 'em', 'u', 'ol', 'ul', 'a'],
  },
  {
    id: 'word_desktop_msonormal_plain_with_op',
    source: 'Microsoft Word Desktop: два абзаца MsoNormal с <o:p>&nbsp;</o:p> без стилей',
    html: `${WORD_HEAD}<body><!--StartFragment--><p class=MsoNormal><span lang=RU>Первый абзац пояснительной записки.<o:p>&nbsp;</o:p></span></p><p class=MsoNormal><span lang=RU>Второй абзац без форматирования.<o:p>&nbsp;</o:p></span></p><!--EndFragment--></body></html>`,
    plain: 'Первый абзац пояснительной записки.\r\nВторой абзац без форматирования.',
    expectedOfferKind: null,
    expectIntercepted: true,
    mustContainText: ['Первый абзац пояснительной записки.', 'Второй абзац без форматирования.'],
    mustNotHaveSelectors: ['strong', 'em', 'u', 'ol', 'ul'],
  },
  {
    id: 'word_desktop_rich_styles_link_and_bookmark',
    source:
      'Microsoft Word Desktop: жирный, курсив, подчёркивание, зачёркивание, синяя ссылка и якорь',
    html: `${WORD_HEAD}<body><!--StartFragment--><p class=MsoNormal><a name="_Toc12345">Раздел 2</a>: <span style='font-weight:bold'>Срочно</span>, <span style='font-style:italic'>проверить</span>, <span style='text-decoration:underline'>подпись</span>, <strike>старое</strike> и <a href="https://example.com/doc"><span style='color:#0563C1;text-decoration:underline'>Портал</span></a><o:p></o:p></p><!--EndFragment--></body></html>`,
    plain: 'Раздел 2: Срочно, проверить, подпись, старое и Портал',
    expectedOfferKind: 'external-rich',
    expectIntercepted: true,
    mustContainText: ['Раздел 2:', 'Срочно', 'проверить', 'подпись', 'старое', 'Портал'],
    mustHaveSelectors: ['strong', 'em', 'u', 's', 'a[href="https://example.com/doc"]'],
    mustNotHaveSelectors: ['a u'],
  },
  {
    id: 'word_desktop_mso_list_bullet',
    source: 'Microsoft Word Desktop: маркированный список MsoListParagraph с Symbol и &nbsp;',
    html: `${WORD_HEAD}<body><!--StartFragment--><p class=MsoListParagraph style='mso-list:l0 level1 lfo1'><![if !supportLists]><span style='font-family:Symbol'><span style='mso-list:Ignore'>·<span style='font:7.0pt "Times New Roman"'>&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;</span></span></span><![endif]>Проверить <b>кабель</b><o:p></o:p></p><p class=MsoListParagraph style='mso-list:l0 level1 lfo1'><![if !supportLists]><span style='font-family:Symbol'><span style='mso-list:Ignore'>·<span style='font:7.0pt "Times New Roman"'>&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;</span></span></span><![endif]>Согласовать <i>лотки</i><o:p></o:p></p><!--EndFragment--></body></html>`,
    plain: '·\tПроверить кабель\n·\tСогласовать лотки',
    expectedOfferKind: 'external-rich',
    expectIntercepted: true,
    mustContainText: ['- Проверить кабель', '- Согласовать лотки'],
    mustHaveSelectors: ['strong', 'em'],
    mustNotHaveSelectors: ['ul', 'ol'],
  },
  {
    id: 'word_desktop_mso_list_ordered_from_10',
    source: 'Microsoft Word Desktop: нумерованный список MsoListParagraph с 10. и 11.',
    html: `${WORD_HEAD}<body><!--StartFragment--><p class=MsoListParagraph style='mso-list:l1 level1 lfo2'><![if !supportLists]><span style='mso-list:Ignore'>10.<span style='font:7.0pt "Times New Roman"'>&nbsp;&nbsp;</span></span><![endif]>1257-ССР-1 ОС-2.1и<o:p></o:p></p><p class=MsoListParagraph style='mso-list:l1 level1 lfo2'><![if !supportLists]><span style='mso-list:Ignore'>11.<span style='font:7.0pt "Times New Roman"'>&nbsp;&nbsp;</span></span><![endif]>ВОС-1 25.11<o:p></o:p></p><!--EndFragment--></body></html>`,
    plain: '10.\t1257-ССР-1 ОС-2.1и\n11.\tВОС-1 25.11',
    expectedOfferKind: null,
    expectIntercepted: true,
    mustContainText: ['10. 1257-ССР-1 ОС-2.1и', '11. ВОС-1 25.11'],
    mustNotHaveSelectors: ['ol', 'ul'],
  },
  {
    id: 'word_web_onlyoffice_ol_start_zwsp',
    source: 'Word Web / ONLYOFFICE: <ol start="10"> с инлайн-стилями и невидимыми \\u200B/\\uFEFF',
    html: '<meta charset="utf-8"><ol start="10"><li>\uFEFF<strong>1257-ССР-1</strong>\u200B <em>25.11</em></li><li><span style="text-decoration: underline">ВОС-1</span></li></ol>',
    plain: '10. 1257-ССР-1 25.11\n11. ВОС-1',
    expectedOfferKind: 'external-list',
    expectIntercepted: true,
    mustContainText: ['10. 1257-ССР-1 25.11', '11. ВОС-1'],
    mustHaveSelectors: ['strong', 'em', 'u'],
    mustNotHaveSelectors: ['ol', 'ul'],
  },
  {
    id: 'google_docs_plain_normal_b_wrapper',
    source: 'Google Docs: обычный текст в обёртке <b style="font-weight:normal">',
    html: '<meta charset="utf-8"><b style="font-weight:normal;" id="docs-internal-guid-12345"><p dir="ltr" style="line-height:1.38;"><span style="font-size:11pt;font-family:Arial;color:#000000;background-color:transparent;font-weight:400;">Обычный текст из Google Документов без стилей</span></p></b>',
    plain: 'Обычный текст из Google Документов без стилей',
    expectedOfferKind: null,
    expectIntercepted: true,
    mustContainText: ['Обычный текст из Google Документов без стилей'],
    mustNotHaveSelectors: ['strong', 'b', 'em', 'u'],
  },
  {
    id: 'google_docs_rich_inside_normal_b',
    source:
      'Google Docs: жирный, курсив, зачёркивание и ссылка внутри <b style="font-weight:normal">',
    html: '<b style="font-weight:normal;" id="docs-internal-guid-999"><span style="font-weight:700;">Важно:</span> <span style="font-style:italic;">проверить</span> <span style="text-decoration:line-through;">черновик</span> и <a href="https://docs.example.com" style="text-decoration:none;"><span style="color:#1155cc;text-decoration:underline;">таблицу</span></a></b>',
    plain: 'Важно: проверить черновик и таблицу',
    expectedOfferKind: 'external-rich',
    expectIntercepted: true,
    mustContainText: ['Важно:', 'проверить', 'черновик', 'таблицу'],
    mustHaveSelectors: ['strong', 'em', 's', 'a[href="https://docs.example.com"]'],
    mustNotHaveSelectors: ['a u'],
  },
  {
    id: 'outlook_entities_and_angle_brackets',
    source: 'Outlook / почта: HTML-сущности, кавычки, амперсанд и знаки < > в тексте',
    html: '<div class="WordSection1"><p class="MsoNormal"><span>&laquo;Пассатпроект&raquo; &mdash; кабель &amp; лотки, условие a &lt; b &gt; c<o:p>&nbsp;</o:p></span></p></div>',
    plain: '«Пассатпроект» — кабель & лотки, условие a < b > c',
    expectedOfferKind: null,
    expectIntercepted: true,
    mustContainText: ['«Пассатпроект»', 'кабель & лотки', 'a < b > c'],
  },
  {
    id: 'browser_wiki_nested_spans_and_buttons',
    source: 'Браузер (Википедия): вложенные <span>, ссылка, <button>, <svg>, <img>',
    html: '<div class="mw-parser-output"><p><span class="mw-headline"><span>Стандарт </span><a href="https://ru.wikipedia.org/wiki/GOST"><span>ГОСТ 31565</span></a></span><button>Править</button><svg><path d="M0 0"/></svg><img src="https://evil.example/px.png"/></p></div>',
    plain: 'Стандарт ГОСТ 31565',
    expectedOfferKind: 'external-rich',
    expectIntercepted: true,
    mustContainText: ['Стандарт', 'ГОСТ 31565'],
    mustHaveSelectors: ['a[href="https://ru.wikipedia.org/wiki/GOST"]'],
    mustNotHaveSelectors: ['button', 'svg', 'img'],
  },
  {
    id: 'excel_single_cell_multiline',
    source: 'Microsoft Excel: одна ячейка с переносом строки и mso-spacerun',
    html: '<html xmlns:x="urn:schemas-microsoft-com:office:excel"><head><style>td { mso-number-format:"@"; }</style></head><body><!--StartFragment--><span style="mso-spacerun:yes">Смета ОС-2</span><br style="mso-data-placement:same-cell"><span>Итого: 120&nbsp;000 руб.</span><!--EndFragment--></body></html>',
    plain: 'Смета ОС-2\nИтого: 120 000 руб.',
    expectedOfferKind: null,
    expectIntercepted: true,
    mustContainText: ['Смета ОС-2', 'Итого: 120 000 руб.'],
  },
  {
    id: 'telegram_plain_construction_codes',
    source: 'Telegram / Bitrix24: обычный текст со строительными шифрами (без HTML)',
    html: '',
    plain: '10. 1257-ССР-1 ОС-2.1и\n11. ВОС-1 25.11\n- 150 мм\n+ 20 кПа\n#404\n2*3*4 и foo_bar_baz',
    expectedOfferKind: null,
    expectIntercepted: false,
    mustContainText: ['10. 1257-ССР-1 ОС-2.1и', '11. ВОС-1 25.11', '- 150 мм', '+ 20 кПа', '#404'],
    mustNotHaveSelectors: ['ol', 'ul', 'h1', 'em', 'strong'],
  },
  {
    id: 'nodus_chat_rich_inline_native',
    source: 'Родной буфер Nodus: инлайн с цветом, маркером, подчёркиванием и жирным',
    html: wrapNodusClipboardHtml(
      '<strong>Срочно</strong> <span data-rt-color="red">проверить</span> <mark data-rt-bg="yellow">смету</mark> <u data-rt-u="">сегодня</u>',
    ),
    plain: 'Срочно проверить смету сегодня',
    expectedOfferKind: null,
    expectIntercepted: false,
    mustContainText: ['Срочно', 'проверить', 'смету', 'сегодня'],
    mustHaveSelectors: ['strong', 'span[data-rt-color="red"]', 'mark[data-rt-bg="yellow"]', 'u'],
  },
  {
    id: 'nodus_chat_rich_block_list_native',
    source: 'Родной буфер Nodus: блок с <ol start="10">, цветом и ссылкой',
    html: wrapNodusClipboardHtml(
      '<p><strong>План</strong>:</p><ol start="10"><li><span data-rt-color="blue">Шаг 10</span></li><li><a href="https://example.com">Документ</a></li></ol>',
    ),
    plain: 'План:\n10. Шаг 10\n11. Документ',
    expectedOfferKind: null,
    expectIntercepted: false,
    mustContainText: ['План:', 'Шаг 10', 'Документ'],
    mustHaveSelectors: [
      'strong',
      'ol[start="10"]',
      'span[data-rt-color="blue"]',
      'a[href="https://example.com"]',
    ],
  },
  {
    id: 'raw_markdown_explicit_pairs',
    source: 'Сырой Markdown (text/plain без HTML): явная парная разметка',
    html: '',
    plain: '**Важно**: ~~старое~~ и [акт](https://example.com/act)',
    expectedOfferKind: 'raw-markdown',
    expectIntercepted: true,
    mustContainText: ['**Важно**: ~~старое~~', 'https://example.com/act'],
    mustNotHaveSelectors: ['strong', 's', 'a'],
  },
  {
    id: 'word_desktop_cyrillic_punctuation_and_empty_tags',
    source:
      'Microsoft Word Desktop: кириллица с «кавычками»/(скобками) в стилях и пустые <b></b>/<i> </i>',
    html: `${WORD_HEAD}<body><!--StartFragment--><p class=MsoNormal><b></b><span style='font-weight:bold'>«Срочно»</span><i> </i><span style='font-style:italic'>(проверить!)</span><o:p>&nbsp;</o:p></p><!--EndFragment--></body></html>`,
    plain: '«Срочно» (проверить!)',
    expectedOfferKind: 'external-rich',
    expectIntercepted: true,
    mustContainText: ['«Срочно»', '(проверить!)'],
    mustHaveSelectors: ['strong', 'em'],
  },
  {
    id: 'excel_word_table_html',
    source: 'Microsoft Word / Excel: таблица <table> с заголовком, стилями и <o:p>',
    html: `${WORD_HEAD}<body><!--StartFragment--><table class=MsoTableGrid><tr><th><p class=MsoNormal><b>Позиция</b><o:p>&nbsp;</o:p></p></th><th><p class=MsoNormal><b>Сумма</b><o:p>&nbsp;</o:p></p></th></tr><tr><td><p class=MsoNormal>Кабель ОС-2<o:p>&nbsp;</o:p></p></td><td><p class=MsoNormal>120 000<o:p>&nbsp;</o:p></p></td></tr></table><!--EndFragment--></body></html>`,
    plain: 'Позиция\tСумма\nКабель ОС-2\t120 000',
    expectedOfferKind: null,
    expectIntercepted: true,
    mustContainText: ['Позиция', 'Сумма', 'Кабель ОС-2', '120 000'],
    mustHaveSelectors: ['table', 'tr', 'td'],
  },
  {
    id: 'word_desktop_bidi_bold_and_normal_span',
    source:
      'Microsoft Word Desktop: <b style="mso-bidi-font-weight:normal"> сохраняет жирность, а mso-bidi-font-weight:bold на span не делает жирным',
    html: `${WORD_HEAD}<body><!--StartFragment--><p class=MsoNormal><b style='mso-bidi-font-weight:normal'><span lang=RU>Важно</span></b> и <span style='mso-bidi-font-weight:bold;mso-bidi-font-style:italic'>обычный текст</span><o:p>&nbsp;</o:p></p><!--EndFragment--></body></html>`,
    plain: 'Важно и обычный текст',
    expectedOfferKind: 'external-rich',
    expectIntercepted: true,
    mustContainText: ['Важно', 'обычный текст'],
    mustHaveSelectors: ['strong'],
    mustNotHaveSelectors: ['em'],
  },
  {
    id: 'word_desktop_multilevel_list_and_html5_comment',
    source:
      'Microsoft Word / Outlook: многоуровневый 1.1. и <!--[if !supportLists]--> перед далёким <!--[if mso]>',
    html: `${WORD_HEAD}<body><!--StartFragment--><p class=MsoListParagraph style='mso-list:l0 level2'><!--[if !supportLists]--><span style='mso-list:Ignore'>1.1.<span style='font:7.0pt "Times New Roman"'>&nbsp;&nbsp;</span></span><!--[endif]-->Раздел сметы №1<o:p></o:p></p><p class=MsoListParagraph style='mso-list:l0 level2'><!--[if !supportLists]--><span style='mso-list:Ignore'>2.3.1.<span style='font:7.0pt "Times New Roman"'>&nbsp;&nbsp;</span></span><!--[endif]-->Подраздел кабеля<o:p></o:p></p><!--[if gte mso 9]><xml><w:WordDocument/></xml><![endif]--><!--EndFragment--></body></html>`,
    plain: '1.1.\tРаздел сметы №1\n2.3.1.\tПодраздел кабеля',
    expectedOfferKind: null,
    expectIntercepted: true,
    mustContainText: ['1.1. Раздел сметы №1', '2.3.1. Подраздел кабеля'],
    mustNotHaveSelectors: ['ol', 'ul'],
  },
  {
    id: 'word_conditional_table_and_noscript_list',
    source: 'Outlook / веб: <table> в условном комментарии и <noscript><ul> не ломают ветвление',
    html: `<!--[if mso]><table><tr><td>hidden</td></tr></table><![endif]--><noscript><ul><li>hidden</li></ul></noscript><p><strong>Видимый</strong> текст</p>`,
    plain: 'Видимый текст',
    expectedOfferKind: 'external-rich',
    expectIntercepted: true,
    mustContainText: ['Видимый', 'текст'],
    mustHaveSelectors: ['strong'],
    mustNotHaveSelectors: ['table', 'ul', 'ol'],
  },
  {
    id: 'adversarial_xss_and_empty_wrappers',
    source: 'Враждебный HTML: <script>, <img onerror>, javascript:, пустые <span>, <a> и <b></b>',
    html: '<script>alert(1)</script><img src="x" onerror="alert(1)"><a href="javascript:alert(1)">ссылка-ловушка</a> <a href="/\t/evil.com">обход</a> <span><a><span><b></b><i> </i>чистый текст</span></a></span>',
    plain: 'ссылка-ловушка обход чистый текст',
    expectedOfferKind: null,
    expectIntercepted: true,
    mustContainText: ['ссылка-ловушка', 'обход', 'чистый текст'],
    mustNotHaveSelectors: ['script', 'img', 'a', 'strong', 'b', 'em', 'i'],
  },
];
