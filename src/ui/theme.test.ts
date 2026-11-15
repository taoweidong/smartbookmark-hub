import { afterEach, describe, expect, it, vi } from 'vitest';
import { applyTheme, resolveTheme, watchSystemTheme } from './theme';

function mockMatchMedia(matches: boolean) {
  const listeners = new Set<() => void>();
  const query = {
    matches,
    addEventListener: (_: string, cb: () => void) => listeners.add(cb),
    removeEventListener: (_: string, cb: () => void) => listeners.delete(cb),
  };
  const matchMedia = vi.fn(() => query);
  vi.stubGlobal('matchMedia', matchMedia);
  Object.defineProperty(window, 'matchMedia', { value: matchMedia, configurable: true, writable: true });
  return { matchMedia, fire: () => listeners.forEach((cb) => cb()), listeners };
}

afterEach(() => {
  vi.unstubAllGlobals();
  document.documentElement.className = '';
  delete document.documentElement.dataset.accent;
});

describe('resolveTheme', () => {
  it('light / dark 直接透传', () => {
    expect(resolveTheme('light')).toBe('light');
    expect(resolveTheme('dark')).toBe('dark');
  });

  it('system 跟随 prefers-color-scheme', () => {
    mockMatchMedia(true);
    expect(resolveTheme('system')).toBe('light');
    mockMatchMedia(false);
    expect(resolveTheme('system')).toBe('dark');
  });

  it('matchMedia 缺失时 system 兜底 dark', () => {
    Object.defineProperty(window, 'matchMedia', { value: undefined, configurable: true, writable: true });
    expect(resolveTheme('system')).toBe('dark');
  });
});

describe('applyTheme', () => {
  it('切换 root class 与 accent 数据集', () => {
    applyTheme('light', 'azure');
    expect(document.documentElement.classList.contains('light')).toBe(true);
    expect(document.documentElement.classList.contains('dark')).toBe(false);
    expect(document.documentElement.dataset.accent).toBe('azure');

    applyTheme('dark', 'gilt');
    expect(document.documentElement.classList.contains('dark')).toBe(true);
    expect(document.documentElement.classList.contains('light')).toBe(false);
  });

  it('镜像记录模式而非解析结果，system 用户下次启动才能重新跟随系统', () => {
    mockMatchMedia(true);
    applyTheme('system', 'gilt');
    expect(document.documentElement.classList.contains('light')).toBe(true);
    expect(localStorage.getItem('sbh:theme')).toBe('system');
  });

  it('显式模式的镜像即为该模式', () => {
    applyTheme('light', 'gilt');
    expect(localStorage.getItem('sbh:theme')).toBe('light');
    applyTheme('dark', 'gilt');
    expect(localStorage.getItem('sbh:theme')).toBe('dark');
  });

  it('localStorage 不可写时不抛异常，主题仍然生效', () => {
    const spy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError');
    });
    expect(() => applyTheme('light', 'gilt')).not.toThrow();
    expect(document.documentElement.classList.contains('light')).toBe(true);
    spy.mockRestore();
  });
});

describe('watchSystemTheme', () => {
  it('注册与注销系统主题监听', () => {
    const { fire, listeners } = mockMatchMedia(false);
    const callback = vi.fn();
    const stop = watchSystemTheme(callback);
    expect(listeners.size).toBe(1);
    fire();
    expect(callback).toHaveBeenCalledTimes(1);
    stop();
    expect(listeners.size).toBe(0);
    fire();
    expect(callback).toHaveBeenCalledTimes(1);
  });

  it('matchMedia 缺失时返回可用的空注销函数', () => {
    Object.defineProperty(window, 'matchMedia', { value: undefined, configurable: true, writable: true });
    const stop = watchSystemTheme(vi.fn());
    expect(() => stop()).not.toThrow();
  });
});