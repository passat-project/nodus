import { http, passthrough } from 'msw';
import { setupWorker } from 'msw/browser';

import { getApiMockConfig } from '../shared/api/api-mock-config.js';
import { buildMockHandlers } from './mocks-handlers.js';

/**
 * MSW-воркер (#48): собирается ТОЛЬКО из хендлеров мокаемых доменов
 * (VITE_API_MOCK). При 'false'/пустом флаге модуль не импортируется вовсе
 * (гейт в main.tsx) — воркер не стартует и msw не грузится.
 */
/**
 * Первый обработчик отпускает в сеть всё, что не `/api/`: модули dev-сервера и статика иначе
 * примеряются к каждому из сотен обработчиков моков. Прогрев маршрутов после загрузки страницы —
 * это сотни таких запросов, и интерфейс на несколько секунд подвисал.
 */
const staticBypass = http.all('*', ({ request }) =>
  new URL(request.url).pathname.startsWith('/api/') ? undefined : passthrough(),
);

export const worker = setupWorker(staticBypass, ...buildMockHandlers(getApiMockConfig().domains));
