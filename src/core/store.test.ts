import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bookmarkService, flattenTree } from './bookmarks';
import { buildEntries } from './search';
import { defaultSettings } from './settings';
import { getBackend } from './backend';
import { SETTINGS_KEY } from './constants';
import { activeTab, store, teardownStore } from './store';

async function seedEntries(count = 1): Promise<void> {
  const flat = Array.from({ length: count }, (_, index) => ({
    id: `b${index + 1}`,
    title: index === 0 ? '知乎' : `书签${index}`,
    url: `https://site${index}.example.com/`,
    parentId: '1',
    folderPath: ['书签栏'],
    dateAdded: Date.now() - index * 1000,
  }));
  store.setState({ entries: await buildEntries(flat, {}), flat });
}

describe('store.init', () => {
  it('首次 init 载入书签并为默认页签种子常用文件夹', async () => {
    await store.getState().init();

    expect(store.getState().initialized).toBe(true);
    expect(store.getState().loading).toBe(false);
    expect(store.getState().flat.length).toBeGreaterThan(0);
    expect(store.getState().settings.dashboard.seeded).toBe(true);
    expect(store.getState().settings.dashboard.tabs[0].folderIds.length).toBeGreaterThan(0);
  });

  it('重复 init 不会重复种子与重复订阅', async () => {
    await store.getState().init();
    const first = store.getState().settings.dashboard.tabs[0].folderIds;
    await store.getState().init();
    expect(store.getState().settings.dashboard.tabs[0].folderIds).toEqual(first);
  });
});

describe('store.refresh', () => {
  it('书签被删除后自动清洗失效的选择项', async () => {
    await store.getState().init();
    const flat = store.getState().flat;
    const victim = flat[0];

    store.getState().selectMany([victim.id, 'ghost-id']);
    expect(store.getState().selectedIds).toContain(victim.id);

    await bookmarkService.remove(victim.id);
    await store.getState().refresh();

    expect(store.getState().selectedIds).not.toContain(victim.id);
    expect(store.getState().selectedIds).not.toContain('ghost-id');
  });

  it('重建 entries 并保持 tree/flat/totalCount 一致', async () => {
    await store.getState().init();
    const { tree, flat, totalCount } = store.getState();
    expect(flat).toEqual(flattenTree(tree));
    expect(totalCount).toBe(flat.length);
  });

  it('慢 refresh 完成后不覆盖更晚发起的 refresh 结果（v3 S10）', async () => {
    await store.getState().init();
    const victim = store.getState().flat[0];
    const staleTree = await bookmarkService.getTree();
    await bookmarkService.remove(victim.id);
    const freshTree = await bookmarkService.getTree();

    const backend = getBackend();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let calls = 0;
    vi.spyOn(backend, 'getTree').mockImplementation(async () => {
      calls += 1;
      if (calls === 1) {
        await gate;
        return staleTree;
      }
      return freshTree;
    });

    const slow = store.getState().refresh();
    const fast = store.getState().refresh();
    await fast;
    expect(store.getState().flat.some((item) => item.id === victim.id)).toBe(false);

    release();
    await slow;
    expect(store.getState().flat.some((item) => item.id === victim.id)).toBe(false);
    expect(store.getState().totalCount).toBe(flattenTree(freshTree).length);
  });
});

describe('store.runSearch', () => {
  it('按当前 entries 产出书签结果与网页兜底', async () => {
    await seedEntries(2);
    store.getState().setQuery('知乎');
    await store.getState().runSearch('知乎');
    const results = store.getState().results;
    expect(results.length).toBeGreaterThanOrEqual(2);
    expect(results[0].kind).toBe('bookmark');
    expect(results[0].title).toBe('知乎');
    expect(results[results.length - 1].kind).toBe('web');
  });

  it('查询已被更新时丢弃过期结果（竞态防护）', async () => {
    await seedEntries(1);
    const pending = store.getState().runSearch('知乎');
    store.getState().setQuery('别的词');
    await pending;
    expect(store.getState().results).toEqual([]);
    expect(store.getState().searching).toBe(false);
  });

  it('空查询直接清空结果', async () => {
    await seedEntries(1);
    store.setState({ results: [{ kind: 'web', id: 'w', title: '', url: '', subtitle: '', score: -1, matchedOn: '' }] });
    await store.getState().runSearch('   ');
    expect(store.getState().results).toEqual([]);
  });
});

describe('store.mutate', () => {
  it('成功时刷新并推送成功 toast', async () => {
    await store.getState().init();
    const ok = await store.getState().mutate('操作完成', async () => {});
    expect(ok).toBe(true);
    const toast = store.getState().toasts.find((item) => item.message === '操作完成');
    expect(toast?.tone).toBe('success');
  });

  it('失败时返回 false 并推送危险 toast', async () => {
    await store.getState().init();
    const ok = await store.getState().mutate('会失败', async () => {
      throw new Error('后端爆炸');
    });
    expect(ok).toBe(false);
    const toast = store.getState().toasts.find((item) => item.message === '后端爆炸');
    expect(toast?.tone).toBe('danger');
  });
});

describe('store.pushToast', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('最多保留 4 条 toast', () => {
    for (let i = 0; i < 6; i += 1) store.getState().pushToast({ message: `m${i}`, tone: 'info' });
    const messages = store.getState().toasts.map((toast) => toast.message);
    expect(store.getState().toasts).toHaveLength(4);
    expect(messages).toEqual(['m2', 'm3', 'm4', 'm5']);
  });

  it('普通 toast 4.2s 后自动消失', () => {
    store.getState().pushToast({ message: '临时', tone: 'info' });
    vi.advanceTimersByTime(4199);
    expect(store.getState().toasts).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(store.getState().toasts).toHaveLength(0);
  });

  it('带撤销的 toast 保留到 8s 撤销窗口结束', () => {
    store.getState().pushToast({ message: '可撤销', tone: 'warning', undo: () => {} });
    vi.advanceTimersByTime(4200);
    expect(store.getState().toasts).toHaveLength(1);
    vi.advanceTimersByTime(3800);
    expect(store.getState().toasts).toHaveLength(0);
  });

  it('dismissToast 立即移除并清理定时器', () => {
    const id = store.getState().pushToast({ message: '手动', tone: 'info' });
    store.getState().dismissToast(id);
    expect(store.getState().toasts).toHaveLength(0);
    vi.advanceTimersByTime(10_000);
    expect(store.getState().toasts).toHaveLength(0);
  });
});

describe('store.setQuery', () => {
  it('空查询立即清空结果与 searching', () => {
    store.setState({ results: [{ kind: 'web', id: 'w', title: '', url: '', subtitle: '', score: -1, matchedOn: '' }], searching: true });
    store.getState().setQuery('');
    expect(store.getState().results).toEqual([]);
    expect(store.getState().searching).toBe(false);
  });
});

describe('store.updateSettings 失败兜底', () => {
  it('存储写入失败时推送危险 toast 且不向上抛出', async () => {
    await store.getState().init();
    const backend = getBackend();
    const before = store.getState().settings.theme;
    vi.spyOn(backend, 'storageSet').mockRejectedValueOnce(new Error('写入失败'));

    await expect(store.getState().updateSettings({ theme: 'light' })).resolves.toBeUndefined();

    expect(store.getState().toasts.some((toast) => toast.message === '写入失败')).toBe(true);
    expect(store.getState().settings.theme).toBe(before);
  });

  it('非 Error 抛出时回退通用文案', async () => {
    await store.getState().init();
    vi.spyOn(getBackend(), 'storageSet').mockRejectedValueOnce('任意故障');
    await store.getState().updateSettings({ theme: 'light' });
    expect(store.getState().toasts.some((toast) => toast.message === '设置保存失败')).toBe(true);
  });

  it('tags 变更触发搜索条目重建', async () => {
    await store.getState().init();
    const flat = [
      { id: 'b1', title: '知乎', url: 'https://zhihu.example.com/', parentId: '1', folderPath: ['书签栏'], dateAdded: 1 },
    ];
    store.setState({ flat, entries: await buildEntries(flat, {}) });
    await store.getState().updateSettings({ tags: { b1: ['工作'] } });
    expect(store.getState().settings.tags).toEqual({ b1: ['工作'] });
    const entry = store.getState().entries.find((item) => item.id === 'b1');
    expect(entry).toBeDefined();
    expect(entry?.tags).toContain('工作');
  });
});

describe('store.init 失败兜底（v3 残留 #2）', () => {
  beforeEach(() => {
    teardownStore();
  });

  it('loadSettings 抛 Error 时记录消息且不向上抛', async () => {
    vi.spyOn(getBackend(), 'storageGet').mockRejectedValueOnce(new Error('存储损坏'));
    await store.getState().init();
    expect(store.getState().error).toBe('存储损坏');
    expect(store.getState().loading).toBe(false);
    expect(store.getState().initialized).toBe(true);
  });

  it('非 Error 抛出时回退「初始化失败」', async () => {
    vi.spyOn(getBackend(), 'storageGet').mockRejectedValueOnce('任意故障');
    await store.getState().init();
    expect(store.getState().error).toBe('初始化失败');
  });
});

describe('store.refresh 失败兜底（v3 残留 #2）', () => {
  beforeEach(() => {
    teardownStore();
  });

  it('getTree 抛 Error 时记录消息并关闭 loading', async () => {
    vi.spyOn(getBackend(), 'getTree').mockRejectedValueOnce(new Error('书签树读取失败'));
    await store.getState().refresh();
    expect(store.getState().error).toBe('书签树读取失败');
    expect(store.getState().loading).toBe(false);
  });

  it('非 Error 抛出时回退通用文案', async () => {
    vi.spyOn(getBackend(), 'getTree').mockRejectedValueOnce('任意故障');
    await store.getState().refresh();
    expect(store.getState().error).toBe('读取书签失败');
    expect(store.getState().loading).toBe(false);
  });
});

describe('store.toggleSelected 作用域分支（v3 残留 #2）', () => {
  it('非叠加点击新项替换当前选择', () => {
    store.setState({ selectedIds: ['a'] });
    store.getState().toggleSelected('b');
    expect(store.getState().selectedIds).toEqual(['b']);
  });

  it('非叠加点击多项中的项时替换为仅该项', () => {
    store.setState({ selectedIds: ['a', 'b'] });
    store.getState().toggleSelected('a');
    expect(store.getState().selectedIds).toEqual(['a']);
  });

  it('非叠加点击唯一已选项清空选择', () => {
    store.setState({ selectedIds: ['a'] });
    store.getState().toggleSelected('a');
    expect(store.getState().selectedIds).toEqual([]);
  });

  it('叠加点击未选项追加', () => {
    store.setState({ selectedIds: ['a'] });
    store.getState().toggleSelected('b', true);
    expect(store.getState().selectedIds).toEqual(['a', 'b']);
  });

  it('叠加点击已选项移除', () => {
    store.setState({ selectedIds: ['a', 'b'] });
    store.getState().toggleSelected('b', true);
    expect(store.getState().selectedIds).toEqual(['a']);
  });
});

describe('store.mutate 分支补齐（v3 残留 #2）', () => {
  it('空标签成功时不推送 toast', async () => {
    await store.getState().init();
    const ok = await store.getState().mutate('', async () => {});
    expect(ok).toBe(true);
    expect(store.getState().toasts).toHaveLength(0);
  });

  it('非 Error 抛出时回退「操作失败」', async () => {
    const ok = await store.getState().mutate('会失败', async () => {
      throw '任意故障';
    });
    expect(ok).toBe(false);
    expect(store.getState().toasts.some((toast) => toast.message === '操作失败')).toBe(true);
  });
});

describe('store 辅助函数与残留分支（v3 残留 #2）', () => {
  it('invalidateHealth 自增 healthNonce', () => {
    const before = store.getState().healthNonce;
    store.getState().invalidateHealth();
    expect(store.getState().healthNonce).toBe(before + 1);
  });

  it('dismissToast 未知 id 静默无副作用', () => {
    store.getState().pushToast({ message: '保留', tone: 'info' });
    expect(() => store.getState().dismissToast('ghost')).not.toThrow();
    expect(store.getState().toasts.map((toast) => toast.message)).toEqual(['保留']);
  });

  it('activeTabId 缺配时回退第一个页签', () => {
    const base = defaultSettings();
    store.setState({
      settings: {
        ...base,
        dashboard: {
          ...base.dashboard,
          tabs: [
            { id: 'tab-a', name: '甲', folderIds: [] },
            { id: 'tab-b', name: '乙', folderIds: [] },
          ],
          activeTabId: 'tab-missing',
        },
      },
    });
    expect(activeTab(store.getState()).id).toBe('tab-a');
  });

  it('teardownStore 清理订阅与定时器并复位状态，可重新 init', async () => {
    await store.getState().init();
    store.getState().pushToast({ message: '可撤销', tone: 'warning', undo: () => {} });
    teardownStore();
    expect(store.getState().toasts).toEqual([]);
    expect(store.getState().initialized).toBe(false);
    expect(store.getState().loading).toBe(false);

    await store.getState().init();
    expect(store.getState().initialized).toBe(true);
    expect(store.getState().flat.length).toBeGreaterThan(0);
  });
});

describe('store.updateTabs', () => {
  it('变换页签后写盘并同步到 store', async () => {
    await store.getState().init();
    const first = store.getState().settings.dashboard.tabs[0];

    const ok = await store.getState().updateTabs(
      (tabs) => tabs.map((tab) => (tab.id === first.id ? { ...tab, name: '日常' } : tab)),
      (tabs) => ({ activeTabId: tabs[0].id }),
    );

    expect(ok).toBe(true);
    expect(store.getState().settings.dashboard.tabs[0].name).toBe('日常');
    expect(store.getState().settings.dashboard.activeTabId).toBe(first.id);
    const persisted = await getBackend().storageGet<{ dashboard: { tabs: { name: string }[] } }>(SETTINGS_KEY);
    expect(persisted?.dashboard.tabs[0].name).toBe('日常');
  });

  it('写入失败时给出错误提示且不向外抛出', async () => {
    await store.getState().init();
    vi.spyOn(getBackend(), 'storageSet').mockRejectedValue(new Error('存储配额已满'));

    const failed = await store.getState().updateTabs((tabs) => [...tabs, { id: 'tab-new', name: '新页签', folderIds: [] }]);

    expect(failed).toBe(false);
    expect(store.getState().settings.dashboard.tabs.some((tab) => tab.id === 'tab-new')).toBe(false);
    expect(store.getState().toasts.at(-1)?.message).toBe('存储配额已满');
    expect(store.getState().toasts.at(-1)?.tone).toBe('danger');
  });
});
