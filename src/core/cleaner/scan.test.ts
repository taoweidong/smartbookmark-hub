import { describe, expect, it, vi } from 'vitest';
import { getBackend, setBackend } from '../backend';
import { CACHE_PREFIX, cache, healthKey } from '../cache';
import { createDemoBackend } from '../demoBackend';
import type { BookmarkNode, LinkHealth } from '../types';
import { listReports, loadReport, runScan, type ScanOptions } from './scan';

function seed(): BookmarkNode[] {
  return [
    {
      id: '0',
      title: '',
      children: [
        {
          id: '1',
          title: '书签栏',
          parentId: '0',
          children: [
            { id: '10', title: '正常', url: 'https://good.com/a', parentId: '1', dateAdded: 1000 },
            { id: '11', title: '死链', url: 'https://dead.com/a', parentId: '1', dateAdded: 2000 },
            { id: '12', title: '被拦截', url: 'https://blocked.com/a', parentId: '1', dateAdded: 3000 },
            { id: '13', title: '重复甲', url: 'https://dup.com/p?utm_source=x', parentId: '1', dateAdded: 4000 },
            { id: '14', title: '重复乙', url: 'https://dup.com/p', parentId: '1', dateAdded: 5000 },
            { id: '15', title: '空文件夹', parentId: '1', children: [] },
          ],
        },
      ],
    },
  ];
}

function mockFetch() {
  return vi.fn(async (url: string) => {
    const status = url.includes('dead.com') ? 404 : url.includes('blocked.com') ? 403 : 200;
    return { status, url } as Response;
  }) as unknown as typeof fetch;
}

function options(fetchImpl: typeof fetch, extra: Partial<ScanOptions> = {}): ScanOptions {
  return {
    concurrency: 2,
    timeoutMs: 1000,
    hostDelayMs: 0,
    cacheDays: 7,
    ignoreWww: true,
    titleThreshold: 0.86,
    force: false,
    onProgress: () => {},
    fetchImpl,
    ...extra,
  };
}

describe('runScan', () => {
  it('产出死链/拦截/重复/空文件夹报告并正确分类', async () => {
    setBackend(createDemoBackend(seed()));
    const fetchImpl = mockFetch();
    const report = await runScan(options(fetchImpl));

    expect(report.total).toBe(5);
    expect(report.checked).toBe(5);
    expect(report.finishedAt).toBeGreaterThan(0);
    expect(report.cancelled).toBe(false);
    expect(report.deadLinks.map((item) => item.bookmark.id)).toEqual(['11']);
    expect(report.blocked.map((item) => item.bookmark.id)).toEqual(['12']);
    expect(report.errors).toEqual([]);
    expect(report.duplicates).toHaveLength(1);
    expect(report.duplicates[0].items.map((item) => item.id).sort()).toEqual(['13', '14']);
    expect(report.emptyFolders.map((folder) => folder.id)).toEqual(['15']);
  });

  it('缓存命中时第二次扫描不再发请求', async () => {
    setBackend(createDemoBackend(seed()));
    const fetchImpl = mockFetch();
    await runScan(options(fetchImpl));
    const firstCalls = (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls.length;
    await runScan(options(fetchImpl));
    expect((fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls.length).toBe(firstCalls);
  });

  it('force 忽略缓存重新检测', async () => {
    setBackend(createDemoBackend(seed()));
    const fetchImpl = mockFetch();
    await runScan(options(fetchImpl));
    const callsBefore = (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls.length;
    await runScan(options(fetchImpl, { force: true }));
    const callsAfter = (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls.length;
    expect(callsAfter - callsBefore).toBe(5);
  });

  it('取消后保留进度并标记 cancelled', async () => {
    setBackend(createDemoBackend(seed()));
    const controller = new AbortController();
    controller.abort();
    const report = await runScan(options(mockFetch(), { signal: controller.signal, concurrency: 1 }));
    expect(report.cancelled).toBe(true);
    expect(report.checked).toBe(0);
    expect(report.finishedAt).toBeUndefined();
    expect(await loadReport(report.id)).toBeDefined();
  });

  it('中断后可从报告续扫至完成', async () => {
    setBackend(createDemoBackend(seed()));
    const controller = new AbortController();
    let calls = 0;
    const fetchImpl = vi.fn(async (url: string) => {
      calls += 1;
      if (calls === 2) controller.abort();
      const status = url.includes('dead.com') ? 404 : url.includes('blocked.com') ? 403 : 200;
      return { status, url } as Response;
    }) as unknown as typeof fetch;

    const partial = await runScan(options(fetchImpl, { signal: controller.signal, concurrency: 1 }));
    expect(partial.cancelled).toBe(true);
    expect(partial.checked).toBeLessThan(5);

    const resumed = await runScan(options(mockFetch(), { reportId: partial.id, concurrency: 1 }));
    expect(resumed.id).toBe(partial.id);
    expect(resumed.cancelled).toBe(false);
    expect(resumed.checked).toBe(5);
    expect(resumed.deadLinks.map((item) => item.bookmark.id)).toEqual(['11']);
  });

  it('报告按时间倒序持久化', async () => {
    setBackend(createDemoBackend(seed()));
    // 用假时钟保证 startedAt 严格递增，不依赖真实计时器粒度
    vi.useFakeTimers({ now: 1_700_000_000_000 });
    try {
      const first = await runScan(options(mockFetch()));
      vi.setSystemTime(1_700_000_000_000 + 60_000);
      const second = await runScan(options(mockFetch()));
      const reports = await listReports();
      expect(reports).toHaveLength(2);
      expect(reports[0].id).toBe(second.id);
      expect(reports[1].id).toBe(first.id);
    } finally {
      vi.useRealTimers();
    }
  });

  it('扫描过程持续回调进度', async () => {
    setBackend(createDemoBackend(seed()));
    const onProgress = vi.fn();
    await runScan(options(mockFetch(), { onProgress }));
    expect(onProgress).toHaveBeenCalled();
    const last = onProgress.mock.calls[onProgress.mock.calls.length - 1][0];
    expect(last.checked).toBe(5);
  });
});
describe('续扫 checkedIds 持久化（v2 R4.4）', () => {
  it('续扫时已检测项（含 ok）不再重复请求，checked 单调不回退', async () => {
    setBackend(createDemoBackend(seed()));
    const controller = new AbortController();
    // 并发 1：第一条 fetch 完成后立即取消，保证 checked=1 的确定性
    const fetchImpl = vi.fn(async (url: string) => {
      if (controller.signal.aborted) return { status: 200, url } as Response;
      const status = url.includes('dead.com') ? 404 : url.includes('blocked.com') ? 403 : 200;
      if (!controller.signal.aborted) controller.abort();
      return { status, url } as Response;
    }) as unknown as typeof fetch;
    const report1 = await runScan(options(fetchImpl, { concurrency: 1, signal: controller.signal }));
    expect(report1.cancelled).toBe(true);
    expect(report1.checked).toBe(1);

    const fetchCalls = fetchImpl as unknown as { mock: { calls: unknown[] } };
    const callsBefore = fetchCalls.mock.calls.length;
    const report2 = await runScan(options(fetchImpl, { reportId: report1.id }));
    expect(report2.cancelled).toBe(false);
    expect(fetchCalls.mock.calls.length - callsBefore).toBe(report2.total - report1.checked);
    expect(report2.checked).toBe(report2.total);
    expect(report2.checkedIds).toHaveLength(report2.total);
  });
});

describe('续扫计数与当前目标集合一致（v3 S8）', () => {
  it('续扫前删除已检测书签后 checked 不超过 total', async () => {
    setBackend(createDemoBackend(seed()));
    const controller = new AbortController();
    const fetchImpl = vi.fn(async (url: string) => {
      const status = url.includes('dead.com') ? 404 : url.includes('blocked.com') ? 403 : 200;
      if (!controller.signal.aborted) controller.abort();
      return { status, url } as Response;
    }) as unknown as typeof fetch;
    const report1 = await runScan(options(fetchImpl, { concurrency: 1, signal: controller.signal }));
    expect(report1.checked).toBe(1);
    expect(report1.checkedIds).toEqual(['10']);

    await getBackend().remove('10');
    const report2 = await runScan(options(mockFetch(), { reportId: report1.id }));
    expect(report2.total).toBe(4);
    expect(report2.checked).toBeLessThanOrEqual(report2.total);
    expect(report2.checked).toBe(4);
    expect(report2.checkedIds).toHaveLength(4);
    expect(report2.checkedIds).not.toContain('10');
  });

  it('续扫前删除已判死链的书签后失败项不再计入 checked', async () => {
    setBackend(createDemoBackend(seed()));
    const controller = new AbortController();
    // 只放行死链一条，随后取消：报告里留下 deadLinks 而没有 checkedIds 覆盖它
    const fetchImpl = vi.fn(async (url: string) => {
      if (!url.includes('dead.com')) return { status: 200, url } as Response;
      controller.abort();
      return { status: 404, url } as Response;
    }) as unknown as typeof fetch;
    const report1 = await runScan(options(fetchImpl, { concurrency: 1, signal: controller.signal }));
    expect(report1.deadLinks.map((item) => item.bookmark.id)).toEqual(['11']);

    await getBackend().remove('11');
    const report2 = await runScan(options(mockFetch(), { reportId: report1.id }));
    expect(report2.total).toBe(4);
    expect(report2.checked).toBe(4);
    expect(report2.checked).toBeLessThanOrEqual(report2.total);
  });
});

describe('健康缓存键（2026-11-11 优化）', () => {
  it('www 域名扫描结果按页面读取口径写入，不因 ignoreWww 失效', async () => {
    const wwwTree: BookmarkNode[] = [
      {
        id: '0',
        title: '',
        children: [
          {
            id: '1',
            title: '书签栏',
            parentId: '0',
            children: [
              { id: '20', title: 'www 站点', url: 'https://www.example.com/a', parentId: '1', dateAdded: 1000 },
            ],
          },
        ],
      },
    ];
    setBackend(createDemoBackend(wwwTree));
    await runScan(options(mockFetch(), { ignoreWww: true }));
    // 页面统一用 canonicalUrl(item.url)（默认不剥 www）查询，键必须保持一致
    expect(await cache.get(CACHE_PREFIX.health + 'https://www.example.com/a')).toBeDefined();
    expect(await cache.get(CACHE_PREFIX.health + 'https://example.com/a')).toBeUndefined();
  });
});

describe('瞬时错误的缓存 TTL（v3 S11）', () => {
  const HOUR = 60 * 60_000;

  function trackingFetch() {
    const urls: string[] = [];
    const impl = vi.fn(async (url: string) => {
      urls.push(url);
      const status = url.includes('dead.com') ? 404 : url.includes('blocked.com') ? 403 : 200;
      return { status, url } as Response;
    }) as unknown as typeof fetch;
    return { impl, urls };
  }

  it('一小时前的 timeout 不再复用，重新检测后转为 ok', async () => {
    setBackend(createDemoBackend(seed()));
    const key = healthKey('https://good.com/a');
    await cache.set<LinkHealth>(key, {
      canonicalUrl: 'https://good.com/a',
      status: 'timeout',
      checkedAt: Date.now() - HOUR,
    });

    const { impl, urls } = trackingFetch();
    const report = await runScan(options(impl));
    expect(report.errors).toEqual([]);
    expect(urls.some((url) => url.includes('good.com'))).toBe(true);
    expect((await cache.get<LinkHealth>(key))?.status).toBe('ok');
  });

  it('短 TTL 内的 timeout 仍复用，避免每次扫描都重打', async () => {
    setBackend(createDemoBackend(seed()));
    const key = healthKey('https://good.com/a');
    await cache.set<LinkHealth>(key, {
      canonicalUrl: 'https://good.com/a',
      status: 'timeout',
      checkedAt: Date.now() - 60_000,
    });

    const { impl, urls } = trackingFetch();
    const report = await runScan(options(impl));
    expect(report.errors.map((item) => item.bookmark.id)).toEqual(['10']);
    expect(urls.some((url) => url.includes('good.com'))).toBe(false);
  });

  it('dead 结果在 cacheDays 内仍复用，不被短 TTL 误伤', async () => {
    setBackend(createDemoBackend(seed()));
    const key = healthKey('https://dead.com/a');
    await cache.set<LinkHealth>(key, {
      canonicalUrl: 'https://dead.com/a',
      status: 'dead',
      httpStatus: 404,
      checkedAt: Date.now() - HOUR,
    });

    const { impl, urls } = trackingFetch();
    const report = await runScan(options(impl));
    expect(report.deadLinks.map((item) => item.bookmark.id)).toEqual(['11']);
    expect(urls.some((url) => url.includes('dead.com'))).toBe(false);
  });
});
