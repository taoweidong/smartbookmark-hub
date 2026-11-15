import { act, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getBackend } from '@/core/backend';
import { SETTINGS_KEY } from '@/core/constants';
import { defaultSettings } from '@/core/settings';
import type { Settings } from '@/core/types';
import { useBootstrap } from './useBootstrap';

function Probe() {
  useBootstrap();
  return null;
}

const root = document.documentElement;

async function seed(over: Partial<Settings>) {
  const settings: Settings = {
    ...defaultSettings(),
    ...over,
    dashboard: { ...defaultSettings().dashboard, seeded: true },
  };
  await getBackend().storageSet(SETTINGS_KEY, settings);
}

// theme-boot.js 在 React 水合前写好的首屏 class
function preset(mode: 'light' | 'dark') {
  root.classList.remove('light', 'dark');
  root.classList.add(mode);
}

function watchClass() {
  const seen: string[] = [];
  const observer = new MutationObserver(() => {
    seen.push(root.classList.contains('light') ? 'light' : 'dark');
  });
  observer.observe(root, { attributes: true, attributeFilter: ['class'] });
  return { seen, stop: () => observer.disconnect() };
}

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
  return { fire: () => listeners.forEach((cb) => cb()), listeners, query };
}

afterEach(() => {
  vi.unstubAllGlobals();
  root.className = '';
  delete root.dataset.accent;
});

describe('useBootstrap 主题水合', () => {
  it('浅色用户首屏全程 light：init 完成前不覆盖 theme-boot 预设', async () => {
    await seed({ theme: 'light', accent: 'azure' });
    preset('light');
    const { seen, stop } = watchClass();

    render(<Probe />);
    await act(async () => {});
    stop();

    expect(seen.filter((mode) => mode === 'dark')).toEqual([]);
    expect(root.classList.contains('light')).toBe(true);
    expect(root.dataset.accent).toBe('azure');
  });

  it('预设为深色但存储是浅色时，init 完成后仍校正为 light', async () => {
    await seed({ theme: 'light' });
    preset('dark');

    render(<Probe />);
    await act(async () => {});

    expect(root.classList.contains('light')).toBe(true);
    expect(localStorage.getItem('sbh:theme')).toBe('light');
  });

  it('无存储设置时按默认深色应用，且写入镜像', async () => {
    preset('light');

    render(<Probe />);
    await act(async () => {});

    expect(root.classList.contains('dark')).toBe(true);
    expect(root.dataset.accent).toBe(defaultSettings().accent);
    expect(localStorage.getItem('sbh:theme')).toBe('dark');
  });

  it('system 模式在 init 后跟随系统偏好，并响应系统切换', async () => {
    const { fire, listeners, query } = mockMatchMedia(true);
    await seed({ theme: 'system' });
    preset('dark');

    render(<Probe />);
    await act(async () => {});

    expect(root.classList.contains('light')).toBe(true);
    expect(listeners.size).toBe(1);
    expect(localStorage.getItem('sbh:theme')).toBe('system');

    query.matches = false;
    fire();
    expect(root.classList.contains('dark')).toBe(true);
  });
});