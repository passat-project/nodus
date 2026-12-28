import {
  type CallHandler,
  type ExecutionContext,
  Injectable,
  type NestInterceptor,
} from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import { Observable } from 'rxjs';

import {
  CLIENT_TAB_ID_HEADER,
  ClientTabContext,
  parseClientTabId,
} from '../http/client-tab-context.js';

/**
 * Глобальный интерцептор контекста вкладки браузера (#1967): читает заголовок
 * `X-Nodus-Tab-Id` и оборачивает выполнение цепочки интерцепторов и контроллера
 * в `ClientTabContext.run(...)`, чтобы `EventBus.emit` знал, какая именно вкладка
 * инициировала мутацию. Невалидный или отсутствующий заголовок тихо игнорируется.
 */
@Injectable()
export class ClientTabInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') {
      return next.handle();
    }
    const request = context.switchToHttp().getRequest<FastifyRequest>();
    const raw = request.headers[CLIENT_TAB_ID_HEADER];
    const tabId = parseClientTabId(Array.isArray(raw) ? raw[0] : raw);
    if (!tabId) {
      return next.handle();
    }
    return new Observable((subscriber) =>
      ClientTabContext.run(tabId, () => {
        const subscription = next.handle().subscribe(subscriber);
        return () => subscription.unsubscribe();
      }),
    );
  }
}
