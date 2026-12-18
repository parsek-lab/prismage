import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useLocalToday } from './use-local-today';

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it('changes the day once at local midnight', () => {
  vi.setSystemTime(new Date(2026, 10, 18, 23, 59, 59));
  let renders = 0;
  const { result } = renderHook(() => {
    renders += 1;
    return useLocalToday();
  });
  expect(result.current).toBe('2026-11-18');
  expect(renders).toBe(1);
  act(() => {
    vi.advanceTimersByTime(2000);
  });
  expect(result.current).toBe('2026-11-19');
  expect(renders).toBe(2);
  act(() => {
    vi.advanceTimersByTime(3_600_000);
  });
  expect(result.current).toBe('2026-11-19');
  expect(renders).toBe(2);
});

it('re-reads the clock when the page becomes visible and on window focus', () => {
  vi.setSystemTime(new Date(2026, 10, 18, 10, 0, 0));
  const { result } = renderHook(() => useLocalToday());
  expect(result.current).toBe('2026-11-18');

  vi.setSystemTime(new Date(2026, 10, 19, 10, 0, 0));
  act(() => {
    document.dispatchEvent(new Event('visibilitychange'));
  });
  expect(result.current).toBe('2026-11-19');

  vi.setSystemTime(new Date(2026, 10, 20, 10, 0, 0));
  act(() => {
    window.dispatchEvent(new Event('focus'));
  });
  expect(result.current).toBe('2026-11-20');
});

it('keeps the same day and value when the clock has not changed day', () => {
  vi.setSystemTime(new Date(2026, 10, 18, 8, 0, 0));
  let renders = 0;
  const { result } = renderHook(() => {
    renders += 1;
    return useLocalToday();
  });
  expect(renders).toBe(1);
  vi.setSystemTime(new Date(2026, 10, 18, 20, 0, 0));
  act(() => {
    window.dispatchEvent(new Event('focus'));
  });
  expect(result.current).toBe('2026-11-18');
  expect(renders).toBe(1);
});

it('cleans up the timer and listeners on unmount', () => {
  vi.setSystemTime(new Date(2026, 10, 18, 10, 0, 0));
  const removeFromDocument = vi.spyOn(document, 'removeEventListener');
  const removeFromWindow = vi.spyOn(window, 'removeEventListener');
  const { result, unmount } = renderHook(() => useLocalToday());
  expect(vi.getTimerCount()).toBe(1);
  unmount();
  expect(vi.getTimerCount()).toBe(0);
  expect(removeFromDocument).toHaveBeenCalledWith('visibilitychange', expect.any(Function));
  expect(removeFromWindow).toHaveBeenCalledWith('focus', expect.any(Function));

  vi.setSystemTime(new Date(2026, 10, 19, 10, 0, 0));
  act(() => {
    vi.advanceTimersByTime(86_400_000);
    document.dispatchEvent(new Event('visibilitychange'));
    window.dispatchEvent(new Event('focus'));
  });
  expect(result.current).toBe('2026-11-18');
});
