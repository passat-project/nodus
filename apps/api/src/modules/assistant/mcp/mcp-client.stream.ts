import { McpError } from './mcp-error.js';
import { frameBoundary, parseFrame, type RpcMessage } from './mcp-rpc.js';

/** Потолок тела HTTP-ответа и SSE-потока от MCP-сервера. */
export const MAX_MCP_RESPONSE_BYTES = 1_024 * 1_024;
/** Потолок числа SSE-кадров на один RPC-запрос к MCP-серверу. */
export const MAX_MCP_SSE_FRAMES = 500;

/** Тело ответа с потолком байт: гигантский ответ — сбой сервера, не память. */
export async function readCappedMcpResponse(response: Response): Promise<string> {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  let bytes = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_MCP_RESPONSE_BYTES) {
        throw new McpError('Ответ MCP-сервера слишком большой', 'transport', 'too_large');
      }
      text += decoder.decode(value, { stream: true });
    }
    return text + decoder.decode();
  } catch (error) {
    if (error instanceof McpError) throw error;
    const name = error instanceof Error ? error.name : '';
    const timedOut = name === 'TimeoutError' || name === 'AbortError';
    throw new McpError(
      timedOut ? 'Сервер MCP не ответил вовремя' : 'Обрыв ответа MCP',
      'transport',
      timedOut ? 'timeout' : 'stream',
    );
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

/**
 * Чтение SSE-потока MCP до кадра с нашим `id` с жёсткими лимитами суммарных байт и кадров.
 */
export async function readMcpSseResponse(
  response: Response,
  expectedId: number | null,
): Promise<RpcMessage> {
  if (!response.body) throw new McpError('Пустой поток SSE', 'transport');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let totalBytes = 0;
  let frameCount = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > MAX_MCP_RESPONSE_BYTES) {
        throw new McpError('Ответ MCP-сервера слишком большой', 'transport', 'too_large');
      }
      buffer += decoder.decode(value, { stream: true });
      if (buffer.length > MAX_MCP_RESPONSE_BYTES) {
        throw new McpError('Ответ MCP-сервера слишком большой', 'transport', 'too_large');
      }
      let boundary = frameBoundary(buffer);
      while (boundary) {
        if (++frameCount > MAX_MCP_SSE_FRAMES) {
          throw new McpError('Слишком много кадров SSE от MCP-сервера', 'transport', 'too_large');
        }
        const frame = buffer.slice(0, boundary.index);
        buffer = buffer.slice(boundary.index + boundary.length);
        const message = parseFrame(frame);
        if (message && (expectedId === null || message.id === expectedId)) {
          return message;
        }
        boundary = frameBoundary(buffer);
      }
    }
    buffer += decoder.decode();
    const tail = buffer.trim() ? parseFrame(buffer) : null;
    if (tail && (expectedId === null || tail.id === expectedId)) return tail;
    throw new McpError('Поток SSE закрылся без ответа', 'transport');
  } catch (error) {
    if (error instanceof McpError) throw error;
    const name = error instanceof Error ? error.name : '';
    const timedOut = name === 'TimeoutError' || name === 'AbortError';
    throw new McpError(
      timedOut ? 'Сервер MCP не ответил вовремя' : 'Обрыв потока MCP',
      'transport',
      timedOut ? 'timeout' : 'stream',
    );
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}
