import { useEffect, useState } from 'react';
import { store, useApp } from '@/core/store';
import { applyTheme, watchSystemTheme } from '../theme';

export function useBootstrap(): void {
  const theme = useApp((state) => state.settings.theme);
  const accent = useApp((state) => state.settings.accent);
  // theme-boot.js 已在水合前设好首屏主题；store 的默认值不是用户偏好，
  // 在设置加载完成前应用它会把浅色用户的首屏刷成深色再刷回来。
  const [hydrated, setHydrated] = useState(false);

  useEffect(() => {
    void store.getState().init().then(() => setHydrated(true));
  }, []);

  useEffect(() => {
    if (!hydrated) return;
    applyTheme(theme, accent);
    if (theme !== 'system') return;
    return watchSystemTheme(() => applyTheme(theme, accent));
  }, [theme, accent, hydrated]);
}