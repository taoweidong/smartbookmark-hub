import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CACHE_PREFIX, cache, healthKey, healthUrlFromKey, resetCacheForTests } from './cache';

// jsdom 无 indexedDB，cache 默认落入内存实现。下面这份最小 IDB 替身让真实的
// idb-keyval 代码跑起来，把生产环境实际走的 IndexedDB 分支也纳入管辖（v3 S12）。
interface FakeRequest {
  result?: unknown;
  error?: unknown;
  onsuccess?: () => void;
  onerror?: () => void;
  oncomplete?: () => void;
  onabort?: () => void;
  onupgradeneeded?: () => void;
}

function fakeRequest(produce: () => unknown): FakeRequest {
  const req: FakeRequest = {};
  // 必须异步派发：idb-keyval 在拿到 request 之后才挂 onsuccess
  queueMicrotask(() => {
    try {
      req.result = produce();
      req.onsuccess?.();
      req.oncomplete?.();
    } catch (error) {
      req.error = error;
      req.onerror?.();
      req.onabort?.();
    }
  });
  return req;
}

const idbData = new Map<string, unknown>();
let ghostKey: string | null = null;

function installIndexedDB(): void {
  const open = (): FakeRequest => {
    const req: FakeRequest = {};
    const db = {
      onclose: undefined as undefined | (() => void),
      createObjectStore: () => {},
      transaction: () => {
        const tx: FakeRequest & { objectStore?: () => unknown } = {};
        const objectStore = {
          transaction: tx,
          get: (key: string) =>
            fakeRequest(() => (idbData.has(key) ? structuredClone(idbData.get(key)) : undefined)),
          put: (value: unknown, key: string) => {
            idbData.set(key, structuredClone(value));
          },
          delete: (key: string) => {
            idbData.delete(key);
          },
          getAllKeys: () =>
            fakeRequest(() => (ghostKey ? [...idbData.keys(), ghostKey] : [...idbData.keys()])),
        };
        tx.objectStore = () => objectStore;
        queueMicrotask(() => {
          tx.onsuccess?.();
          tx.oncomplete?.();
        });
        return tx;
      },
    };
    req.result = db;
    queueMicrotask(() => {
      req.onupgradeneeded?.();
      req.onsuccess?.();
    });
    return req;
  };
  (globalThis as { indexedDB?: unknown }).indexedDB = { open };
}

// jsdom 无 indexedDB，cache 自动落入内存实现，恰好覆盖降级路径
describe('cache（内存模式）', () => {
  beforeEach(() => {
    resetCacheForTests();
  });

  it('set/get 往返，缺失键返回 undefined', async () => {
    await cache.set('a', { x: 1 });
    expect(await cache.get<{ x: number }>('a')).toEqual({ x: 1 });
    expect(await cache.get('missing')).toBeUndefined();
  });

  it('del 删除后不可读', async () => {
    await cache.set('a', 1);
    await cache.del('a');
    expect(await cache.get('a')).toBeUndefined();
  });

  it('值经 structuredClone 隔离，修改读取结果不影响存储', async () => {
    await cache.set('obj', { list: [1, 2] });
    const first = await cache.get<{ list: number[] }>('obj');
    first!.list.push(3);
    expect(await cache.get('obj')).toEqual({ list: [1, 2] });
  });

  it('entries 按 prefix 过滤并返回键值对', async () => {
    await cache.set('health:a', 1);
    await cache.set('health:b', 2);
    await cache.set('report:c', 3);
    const entries = await cache.entries<number>(CACHE_PREFIX.health);
    expect(entries).toHaveLength(2);
    expect(Object.fromEntries(entries)).toEqual({ 'health:a': 1, 'health:b': 2 });
  });

  it('clear(prefix) 只清空该前缀', async () => {
    await cache.set('health:a', 1);
    await cache.set('report:c', 3);
    await cache.clear(CACHE_PREFIX.health);
    expect(await cache.get('health:a')).toBeUndefined();
    expect(await cache.get('report:c')).toBe(3);
  });

  it('clear() 清空全部', async () => {
    await cache.set('a', 1);
    await cache.set('b', 2);
    await cache.clear();
    expect(await cache.get('a')).toBeUndefined();
    expect(await cache.get('b')).toBeUndefined();
  });

  it('keys 返回全部键并可按前缀过滤', async () => {
    await cache.set('health:a', 1);
    await cache.set('report:c', 3);
    expect(await cache.keys()).toHaveLength(2);
    expect(await cache.keys('health:')).toEqual(['health:a']);
  });

  it('resetCacheForTests 丢弃全部内存数据', async () => {
    await cache.set('a', 1);
    resetCacheForTests();
    expect(await cache.get('a')).toBeUndefined();
  });

  it('healthKey 不受 ignoreWww 影响，healthUrlFromKey 可反解', () => {
    const key = healthKey('https://www.example.com/a?utm_source=x');
    expect(key).toBe(CACHE_PREFIX.health + 'https://www.example.com/a');
    expect(healthUrlFromKey(key)).toBe('https://www.example.com/a');
  });
});

describe('cache（IndexedDB 模式，v3 S12）', () => {
  beforeEach(() => {
    idbData.clear();
    ghostKey = null;
    resetCacheForTests();
    installIndexedDB();
  });

  afterEach(() => {
    delete (globalThis as { indexedDB?: unknown }).indexedDB;
    resetCacheForTests();
  });

  it('set/get/del 走 IndexedDB 实现，缺失键返回 undefined', async () => {
    await cache.set('a', { x: 1 });
    expect(await cache.get<{ x: number }>('a')).toEqual({ x: 1 });
    expect(await cache.get('missing')).toBeUndefined();
    await cache.del('a');
    expect(await cache.get('a')).toBeUndefined();
  });

  it('值经结构化克隆隔离，修改读取结果不影响存储', async () => {
    await cache.set('obj', { list: [1, 2] });
    (await cache.get<{ list: number[] }>('obj'))!.list.push(3);
    expect(await cache.get('obj')).toEqual({ list: [1, 2] });
  });

  it('keys 与 entries 按前缀过滤', async () => {
    await cache.set('health:a', 1);
    await cache.set('health:b', 2);
    await cache.set('report:c', 3);
    expect(await cache.keys('health:')).toEqual(['health:a', 'health:b']);
    expect(Object.fromEntries(await cache.entries<number>('health:'))).toEqual({
      'health:a': 1,
      'health:b': 2,
    });
  });

  it('entries 跳过 keys 里存在但读不到值的幽灵键', async () => {
    await cache.set('health:a', 1);
    ghostKey = 'health:ghost';
    expect(await cache.keys('health:')).toContain('health:ghost');
    expect(await cache.entries<number>('health:')).toEqual([['health:a', 1]]);
  });

  it('clear(prefix) 只清该前缀，clear() 逐键清空全部', async () => {
    await cache.set('health:a', 1);
    await cache.set('report:c', 3);
    await cache.clear(CACHE_PREFIX.health);
    expect(await cache.get('health:a')).toBeUndefined();
    expect(await cache.get('report:c')).toBe(3);

    await cache.set('health:d', 4);
    await cache.clear();
    expect(await cache.keys()).toEqual([]);
  });

  it('resetCacheForTests 后重新建库，不残留上一轮数据', async () => {
    await cache.set('a', 1);
    resetCacheForTests();
    idbData.clear();
    expect(await cache.get('a')).toBeUndefined();
  });
});
