// @vitest-environment jsdom
import { createElement, Suspense } from 'react';
import { render, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { PAGE_IMPORTS, pageImportForPath, preloadPage } from './page-imports.js';
import { pageLoader, router, type PreloadablePage } from './router.js';

/**
 * Чанк раздела грузится заранее — при обновлении страницы (параллельно входу)
 * и по наведению на раздел (#1051). Таблица адресов обязана покрывать все
 * маршруты роутера: непокрытый раздел ждал бы загрузки чанка после входа.
 */
describe('page-imports: адрес раздела → его чанк (#1051)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('каждый маршрут роутера находит свой импорт; корень и неизвестный путь — нет', () => {
    // Корень — переадресация без страницы; dev-галерея в прод-сборку не входит.
    const skip = new Set(['/', '/dev/ui']);
    const paths = Object.keys(router.routesByPath).filter((path) => !skip.has(path));
    expect(paths.length).toBeGreaterThan(5);
    for (const path of paths) {
      const probe = path.replace(/\$[a-zA-Z]+/g, 'x1');
      expect(pageImportForPath(probe), path).not.toBeNull();
    }
    expect(pageImportForPath('/')).toBeNull();
    expect(pageImportForPath('/unknown-section')).toBeNull();
  });

  it('вложенный адрес раздела — тот же чанк', () => {
    expect(pageImportForPath('/chat/abc-123')).toBe(PAGE_IMPORTS.chat);
    expect(pageImportForPath('/tasks?view=list')).toBe(PAGE_IMPORTS.tasks);
  });

  it('по наведению на раздел чанк грузится до клика; страница — не React.lazy', () => {
    // Роутер вызывает component.preload?.() и молча пропускает страницы без него
    // (router-core, load-client.ts). Проверяются ВСЕ страницы: фильтр «у кого уже
    // есть preload» пропускал бы страницу, собранную через lazy(), — то есть
    // исходный баг #1051. Корень — не страница (inline-компонент без раздела).
    expect(router.options.defaultPreload).toBe('intent');
    const pages = Object.values(router.routesById).filter((route) => {
      // Корневой маршрут (id без path) в перебор не входит: типы опций — объединение.
      const path = (route.options as { path?: unknown }).path;
      return typeof path === 'string' && path !== '/';
    });
    // Страховка от пустого перебора: страниц в дереве больше пяти.
    expect(pages.length).toBeGreaterThan(5);
    for (const route of pages) {
      // Дочерние маршруты под layout-маршрутом раздела (например, `/company/kb/spaces/$spaceId`
      // под `/company`, #1219, #1239) не имеют собственного component — их чанк предзагружает родитель.
      const own = route.options.component as PreloadablePage | undefined;
      const parent = (route.parentRoute?.options as { component?: PreloadablePage } | undefined)
        ?.component;
      const page = own ?? parent;
      // React.lazy при первом рендере всегда приостанавливается — даже с готовым
      // кодом; React после приостановки держит контент ещё 300 мс.
      expect((page as { $$typeof?: symbol } | undefined)?.$$typeof, route.id).not.toBe(
        Symbol.for('react.lazy'),
      );
      expect(typeof page?.preload, route.id).toBe('function');
    }
  });

  it('предзагруженная страница рендерится сразу — без ожидания и без скелета', async () => {
    const importer = vi.fn(async () => ({ default: () => 'содержимое раздела' }));
    const Page = pageLoader(importer);
    await Page.preload();

    let skeletonShown = false;
    const Skeleton = () => {
      skeletonShown = true;
      return 'скелет';
    };
    const view = render(
      createElement(Suspense, { fallback: createElement(Skeleton) }, createElement(Page)),
    );
    // Синхронно, в том же рендере: Suspense не срабатывал, импорт не повторялся.
    expect(view.getByText('содержимое раздела')).toBeTruthy();
    expect(skeletonShown).toBe(false);
    expect(importer).toHaveBeenCalledTimes(1);
    view.unmount();
  });

  it('раздел без предзагрузки ждёт код и затем рендерится; импорт один на все пути', async () => {
    let resolveModule: (module: { default: () => string }) => void = () => {};
    const importer = vi.fn(
      () =>
        new Promise<{ default: () => string }>((resolve) => {
          resolveModule = resolve;
        }),
    );
    const Page = pageLoader(importer);
    const view = render(createElement(Suspense, { fallback: 'скелет' }, createElement(Page)));
    expect(view.getByText('скелет')).toBeTruthy();

    const waiting = Page.preload();
    resolveModule({ default: () => 'раздел' });
    await waiting;
    await waitFor(() => expect(view.getByText('раздел')).toBeTruthy());
    expect(importer).toHaveBeenCalledTimes(1);
    view.unmount();
  });

  it('pageLoader передаёт пропсы загруженному компоненту (ленивые куски вне страниц)', async () => {
    const importer = vi.fn(async () => ({ default: ({ label }: { label: string }) => label }));
    const Part = pageLoader(importer);
    const view = render(
      createElement(Suspense, { fallback: 'скелет' }, createElement(Part, { label: 'карточка' })),
    );
    expect(view.getByText('скелет')).toBeTruthy();
    await waitFor(() => expect(view.getByText('карточка')).toBeTruthy());
    // Код на руках: новые пропсы рендерятся сразу, без ожидания и повторного импорта.
    view.rerender(
      createElement(Suspense, { fallback: 'скелет' }, createElement(Part, { label: 'вторая' })),
    );
    expect(view.getByText('вторая')).toBeTruthy();
    expect(view.queryByText('скелет')).toBeNull();
    expect(importer).toHaveBeenCalledTimes(1);
    view.unmount();
  });

  it('pageLoader: наведение и рендер ждут один импорт; провал предзагрузки не копится и НЕ перезагружает страницу', async () => {
    try {
      const importer = vi.fn(async () => ({ default: () => null }));
      const Page = pageLoader(importer);
      await Page.preload();
      await Page.preload();
      expect(importer).toHaveBeenCalledTimes(1);

      // Устаревший чанк после выкатки: наведение перезагружать страницу не имеет
      // права — терялся бы несохранённый ввод. Ошибка проглочена, попытка повторяется.
      const flaky = vi
        .fn<() => Promise<{ default: () => null }>>()
        .mockRejectedValueOnce(new Error('404'))
        .mockResolvedValue({ default: () => null });
      const Flaky = pageLoader(flaky);
      await expect(Flaky.preload()).resolves.toBeUndefined();
      // Флаг guard ставится непосредственно перед reload: его нет — reload не звался.
      expect(sessionStorage.getItem('nodus-chunk-reload')).toBeNull();
      await Flaky.preload();
      expect(flaky).toHaveBeenCalledTimes(2);
    } finally {
      sessionStorage.removeItem('nodus-chunk-reload');
    }
  });

  it('guard перезагрузки — только на реальном входе: после неудачной предзагрузки вход перезагружает один раз', async () => {
    // jsdom навигацию не реализует («Not implemented» в консоль) — факт reload
    // фиксируем флагом guard, который ставится непосредственно перед ним.
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const dead = vi
        .fn<() => Promise<{ default: () => null }>>()
        .mockRejectedValue(new Error('Failed to fetch dynamically imported module: 404'));
      const Dead = pageLoader(dead);
      await expect(Dead.preload()).resolves.toBeUndefined();
      expect(sessionStorage.getItem('nodus-chunk-reload')).toBeNull();

      const view = render(createElement(Suspense, { fallback: null }, createElement(Dead)));
      await waitFor(() => expect(sessionStorage.getItem('nodus-chunk-reload')).toBe('1'));
      view.unmount();
    } finally {
      consoleError.mockRestore();
      sessionStorage.removeItem('nodus-chunk-reload');
    }
  });

  it('провал предзагрузки не рвёт страницу: перезагрузит guard роутера при входе', async () => {
    const failing = vi.spyOn(PAGE_IMPORTS, 'login').mockRejectedValue(new Error('404'));

    await expect(preloadPage('/login')).resolves.toBeUndefined();
    expect(failing).toHaveBeenCalledTimes(1);
  });

  // Динамический импорт всех страниц (включая тяжёлые чанки PDF и Tiptap БЗ) под V8 coverage.
  it('каждый импорт таблицы разрешается модулем страницы', async () => {
    // Параллельно и с запасом по таймауту: последовательный обход тяжёлых чанков
    // под coverage упирался в 30 с на загруженном CI.
    await Promise.all(
      Object.entries(PAGE_IMPORTS).map(async ([key, load]) => {
        const module = await load();
        expect(typeof module.default, key).toBe('function');
      }),
    );
  }, 120_000);

  it('предзагрузка корня ничего не грузит', async () => {
    const anyLoad = vi.spyOn(PAGE_IMPORTS, 'home');
    await preloadPage('/');
    expect(anyLoad).not.toHaveBeenCalled();
  });
});
