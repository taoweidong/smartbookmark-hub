import { useCallback, useEffect, useState } from 'react';
import { CACHE_PREFIX, cache, healthUrlFromKey } from '@/core/cache';
import { useApp } from '@/core/store';
import type { LinkHealth } from '@/core/types';

export function useHealth(): { health: Map<string, LinkHealth>; reload(): void } {
  const [health, setHealth] = useState<Map<string, LinkHealth>>(new Map());
  const [nonce, setNonce] = useState(0);
  // 设置页清缓存时组件不在场，靠 store 广播触发重读
  const invalidated = useApp((state) => state.healthNonce);

  useEffect(() => {
    let alive = true;
    void cache.entries<LinkHealth>(CACHE_PREFIX.health).then((entries) => {
      if (!alive) return;
      // 与 core/cache.ts 的 healthKey() 配套反解，避免前缀字符串散落两处
      setHealth(new Map(entries.map(([key, value]) => [healthUrlFromKey(key), value])));
    });
    return () => {
      alive = false;
    };
  }, [nonce, invalidated]);

  const reload = useCallback(() => setNonce((value) => value + 1), []);
  return { health, reload };
}
