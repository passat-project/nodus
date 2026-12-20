import { createElement } from 'react';

import type { PreloadablePage } from './page-loader.js';
import { NotFoundScreen } from './shell/system-screens.js';
import { useAuthStore } from '../shared/auth-store.js';

/**
 * Маршрутный гард фичефлагов модулей (I10, W16-07):
 * оборачивает ленивую страницу, сохраняя `preload`, и рендерит `NotFoundScreen`,
 * если модуль отключён для текущего пользователя.
 */
export function withModuleGuard<Props extends object>(
  Page: PreloadablePage<Props>,
  isEnabled: (modules: readonly string[] | undefined) => boolean,
): PreloadablePage<Props> {
  const Guarded: PreloadablePage<Props> = function GuardedPage(props: Props) {
    const modules = useAuthStore((s) => s.user?.modules);
    if (!isEnabled(modules)) return createElement(NotFoundScreen);
    return createElement(Page, props);
  };
  Guarded.preload = () => Page.preload();
  return Guarded;
}
