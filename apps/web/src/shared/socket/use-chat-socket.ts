import { useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';

import { useAuthStore } from '../auth-store.js';
import { connectChatSocket, disconnectChatSocket } from './socket-client.js';

/**
 * Подключение WS чата к жизненному циклу сессии (#104): монтируется один раз
 * в шелле приложения; после логина — соединение, при выходе — разрыв.
 * Состояние сокета тихое (индикаторов нет), поллинг остаётся fallback.
 */
export function useChatSocket(): void {
  const queryClient = useQueryClient();
  const authStatus = useAuthStore((s) => s.status);
  const userId = useAuthStore((s) => s.user?.id ?? null);

  useEffect(() => {
    if (authStatus === 'authenticated') {
      connectChatSocket(queryClient);
    } else {
      disconnectChatSocket();
    }
    return () => {
      // При размонтировании шелла (уход на /invite, /reset, /forgot-password или logout)
      // закрываем сокет, чтобы он не унаследовался следующей сессией (W1-01).
      disconnectChatSocket();
    };
  }, [authStatus, userId, queryClient]);
}
