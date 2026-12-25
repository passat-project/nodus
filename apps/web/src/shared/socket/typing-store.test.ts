import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useTypingStore } from './typing-store.js';

describe('typing-store', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    useTypingStore.getState().reset();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('touch создаёт запись и гасит её по TTL', () => {
    useTypingStore.getState().touch('conv-1', 'user-1');
    expect(useTypingStore.getState().entries['conv-1']?.['user-1']).toEqual(expect.any(Number));

    vi.advanceTimersByTime(4_050);
    expect(useTypingStore.getState().entries['conv-1']).toBeUndefined();
  });

  it('повторный touch продлевает запись; старый таймер не гасит новую', () => {
    useTypingStore.getState().touch('conv-1', 'user-1');
    vi.advanceTimersByTime(2_000);
    useTypingStore.getState().touch('conv-1', 'user-1'); // новая expiry
    vi.advanceTimersByTime(2_100); // истёк срок ПЕРВОЙ записи
    expect(useTypingStore.getState().entries['conv-1']?.['user-1']).toEqual(expect.any(Number));
    vi.advanceTimersByTime(2_000); // истёк срок второй
    expect(useTypingStore.getState().entries['conv-1']).toBeUndefined();
  });

  it('несколько пользователей живут независимо и гаснут каждый своим таймером', () => {
    useTypingStore.getState().touch('conv-1', 'user-1');
    vi.advanceTimersByTime(2_000);
    useTypingStore.getState().touch('conv-1', 'user-2');
    expect(useTypingStore.getState().entries['conv-1']?.['user-1']).toEqual(expect.any(Number));
    expect(useTypingStore.getState().entries['conv-1']?.['user-2']).toEqual(expect.any(Number));
    vi.advanceTimersByTime(2_100); // истёк только user-1
    expect(useTypingStore.getState().entries['conv-1']?.['user-1']).toBeUndefined();
    expect(useTypingStore.getState().entries['conv-1']?.['user-2']).toEqual(expect.any(Number));

    vi.advanceTimersByTime(2_000);
    expect(useTypingStore.getState().entries['conv-1']).toBeUndefined();
  });

  it('повторный touch одного не задевает другого', () => {
    useTypingStore.getState().touch('conv-1', 'user-1');
    useTypingStore.getState().touch('conv-1', 'user-2');
    expect(useTypingStore.getState().entries['conv-1']?.['user-1']).toEqual(expect.any(Number));
    expect(useTypingStore.getState().entries['conv-1']?.['user-2']).toEqual(expect.any(Number));
    vi.advanceTimersByTime(2_000);
    useTypingStore.getState().touch('conv-1', 'user-1');
    expect(useTypingStore.getState().entries['conv-1']?.['user-1']).toEqual(expect.any(Number));
    expect(useTypingStore.getState().entries['conv-1']?.['user-2']).toEqual(expect.any(Number));
    vi.advanceTimersByTime(2_100); // истёк user-2, user-1 продлён
    expect(useTypingStore.getState().entries['conv-1']?.['user-1']).toEqual(expect.any(Number));
    expect(useTypingStore.getState().entries['conv-1']?.['user-2']).toBeUndefined();

    vi.advanceTimersByTime(2_000);
    expect(useTypingStore.getState().entries['conv-1']).toBeUndefined();
  });

  it('записи независимы по беседам и тредам', () => {
    useTypingStore.getState().touch('conv-1', 'user-1');
    useTypingStore.getState().touch('conv-1', 'user-2', 'root-1');
    useTypingStore.getState().touch('conv-2', 'user-3');
    expect(Object.keys(useTypingStore.getState().entries)).toHaveLength(3);
    vi.advanceTimersByTime(4_050);
    expect(Object.keys(useTypingStore.getState().entries)).toHaveLength(0);
  });
});
