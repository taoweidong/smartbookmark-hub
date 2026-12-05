import { createStore } from 'zustand/vanilla';
import { useStore } from 'zustand';
import { getBackend } from './backend';
import { bookmarkService, collectFolders, countBookmarks, flattenTree, type FolderInfo } from './bookmarks';
import { UNDO_WINDOW_MS } from './constants';
import { uid } from './format';
import { buildEntries, searchAll } from './search';
import {
  defaultSettings,
  loadSettings,
  saveSettings,
  subscribeSettings,
  updateTabs as writeTabs,
  type SettingsPatch,
  type TabsPatch,
} from './settings';
import type { BookmarkNode, DashboardTab, FlatBookmark, SearchEntry, SearchResult, Settings, Toast } from './types';

export interface AppState {
  initialized: boolean;
  loading: boolean;
  error: string | null;
  demo: boolean;
  tree: BookmarkNode[];
  flat: FlatBookmark[];
  entries: SearchEntry[];
  folders: FolderInfo[];
  totalCount: number;
  settings: Settings;
  query: string;
  results: SearchResult[];
  searching: boolean;
  selectedIds: string[];
  toasts: Toast[];
  /** 健康体检缓存被外部清空时自增，useHealth 据此重读 */
  healthNonce: number;
}

export interface AppActions {
  init(): Promise<void>;
  refresh(): Promise<void>;
  setQuery(query: string): void;
  runSearch(query: string): Promise<void>;
  updateSettings(patch: SettingsPatch): Promise<void>;
  /**
   * 页签的变换式写入（页签增删改排与常用网站组都走这里），基于队列里的最新页签，连续操作不互相覆盖。
   * patch 与页签同一次落盘。失败时已给出提示，返回 false 让调用方决定是否收尾（如保留编辑中的弹窗）。
   */
  updateTabs(transform: (tabs: DashboardTab[]) => DashboardTab[], patch?: TabsPatch): Promise<boolean>;
  toggleSelected(id: string, additive?: boolean): void;
  selectMany(ids: string[]): void;
  clearSelection(): void;
  invalidateHealth(): void;
  pushToast(toast: Omit<Toast, 'id' | 'createdAt'>): string;
  dismissToast(id: string): void;
  mutate(label: string, action: () => Promise<void>): Promise<boolean>;
}

export type AppStore = AppState & AppActions;

const toastTimers = new Map<string, ReturnType<typeof setTimeout>>();
let refreshTimer: ReturnType<typeof setTimeout> | null = null;
let refreshGeneration = 0;
let unsubscribeBookmarks: (() => void) | null = null;
let unsubscribeSettings: (() => void) | null = null;

function initialState(): AppState {
  return {
    initialized: false,
    loading: true,
    error: null,
    demo: getBackend().kind === 'demo',
    tree: [],
    flat: [],
    entries: [],
    folders: [],
    totalCount: 0,
    settings: defaultSettings(),
    query: '',
    results: [],
    searching: false,
    selectedIds: [],
    toasts: [],
    healthNonce: 0,
  };
}

export const store = createStore<AppStore>()((set, get) => ({
  ...initialState(),

  async init() {
    if (get().initialized) return;
    set({ initialized: true });

    try {
      const settings = await loadSettings();
      set({ settings });
      await get().refresh();

      if (!settings.dashboard.seeded) {
        const folders = get().folders.filter((folder) => !folder.special && folder.totalCount > 0);
        const preferred = folders.filter((folder) => folder.depth === 1);
        const picked = (preferred.length ? preferred : folders).slice(0, 6).map((folder) => folder.id);
        const tabs = settings.dashboard.tabs.map((tab) =>
          tab.id === settings.dashboard.activeTabId ? { ...tab, folderIds: picked } : tab,
        );
        const next = await saveSettings({ dashboard: { tabs, seeded: true } });
        set({ settings: next });
      }
    } catch (error) {
      set({ error: error instanceof Error ? error.message : '初始化失败', loading: false });
    }

    unsubscribeBookmarks?.();
    unsubscribeBookmarks = bookmarkService.onChange(() => {
      if (refreshTimer) clearTimeout(refreshTimer);
      refreshTimer = setTimeout(() => {
        void get().refresh();
      }, 400);
    });

    unsubscribeSettings?.();
    unsubscribeSettings = subscribeSettings(() => {
      void loadSettings().then((settings) => set({ settings }));
    });
  },

  async refresh() {
    const generation = ++refreshGeneration;
    const first = get().tree.length === 0;
    if (first) set({ loading: true });
    try {
      const tree = await bookmarkService.getTree();
      const flat = flattenTree(tree);
      const folders = collectFolders(tree);
      const entries = await buildEntries(flat, get().settings.tags);
      // 慢读取返回时可能已有更晚的 refresh 落盘：丢弃过期结果，避免旧树覆盖新树
      if (generation !== refreshGeneration) return;
      // O(选中) 清洗：Set 替代每选中项一次全量扫描
      const existingIds = new Set<string>([...flat.map((item) => item.id), ...folders.map((folder) => folder.id)]);
      set({
        tree,
        flat,
        folders,
        entries,
        totalCount: countBookmarks(tree),
        loading: false,
        error: null,
        selectedIds: get().selectedIds.filter((id) => existingIds.has(id)),
      });
      const query = get().query;
      if (query.trim()) await get().runSearch(query);
    } catch (error) {
      if (generation !== refreshGeneration) return;
      set({ loading: false, error: error instanceof Error ? error.message : '读取书签失败' });
    }
  },

  setQuery(query) {
    set({ query });
    if (!query.trim()) set({ results: [], searching: false });
  },

  async runSearch(query) {
    const trimmed = query.trim();
    if (!trimmed) {
      set({ results: [], searching: false });
      return;
    }
    set({ searching: true });
    const { entries, settings } = get();
    try {
      const results = await searchAll(entries, trimmed, {
        includeHistory: settings.search.includeHistory,
        historyDays: settings.search.historyDays,
        limit: settings.search.maxResults,
      });
      if (get().query.trim() === trimmed) set({ results, searching: false });
      else set({ searching: false });
    } catch {
      set({ results: [], searching: false });
    }
  },

  async updateSettings(patch) {
    try {
      const next = await saveSettings(patch);
      set({ settings: next });
      if (patch.tags) {
        const entries = await buildEntries(get().flat, next.tags);
        set({ entries });
      }
    } catch (error) {
      // 所有调用方都是 void 触发：在这里统一兜底提示，避免设置保存失败静默
      get().pushToast({
        message: error instanceof Error ? error.message : '设置保存失败',
        tone: 'danger',
      });
    }
  },

  async updateTabs(transform, patch) {
    try {
      set({ settings: await writeTabs(transform, patch) });
      return true;
    } catch (error) {
      // 与 updateSettings 同样由调用方 void 触发：在这里统一兜底提示
      get().pushToast({
        message: error instanceof Error ? error.message : '设置保存失败',
        tone: 'danger',
      });
      return false;
    }
  },

  toggleSelected(id, additive = false) {
    const current = get().selectedIds;
    if (!additive) {
      set({ selectedIds: current.includes(id) && current.length === 1 ? [] : [id] });
      return;
    }
    set({
      selectedIds: current.includes(id) ? current.filter((item) => item !== id) : [...current, id],
    });
  },

  selectMany(ids) {
    set({ selectedIds: [...new Set(ids)] });
  },

  clearSelection() {
    set({ selectedIds: [] });
  },

  invalidateHealth() {
    set({ healthNonce: get().healthNonce + 1 });
  },

  pushToast(toast) {
    const id = uid('toast');
    const entry: Toast = { ...toast, id, createdAt: Date.now() };
    set({ toasts: [...get().toasts, entry].slice(-4) });
    const timer = setTimeout(() => get().dismissToast(id), toast.undo ? UNDO_WINDOW_MS : 4200);
    toastTimers.set(id, timer);
    return id;
  },

  dismissToast(id) {
    const timer = toastTimers.get(id);
    if (timer) clearTimeout(timer);
    toastTimers.delete(id);
    set({ toasts: get().toasts.filter((toast) => toast.id !== id) });
  },

  async mutate(label, action) {
    try {
      await action();
      await get().refresh();
      if (label) get().pushToast({ message: label, tone: 'success' });
      return true;
    } catch (error) {
      get().pushToast({
        message: error instanceof Error ? error.message : '操作失败',
        tone: 'danger',
      });
      return false;
    }
  },
}));

export function useApp<T>(selector: (state: AppStore) => T): T {
  return useStore(store, selector);
}

export function activeTab(state: AppState) {
  return (
    state.settings.dashboard.tabs.find((tab) => tab.id === state.settings.dashboard.activeTabId) ??
    state.settings.dashboard.tabs[0]
  );
}

export function teardownStore(): void {
  unsubscribeBookmarks?.();
  unsubscribeSettings?.();
  unsubscribeBookmarks = null;
  unsubscribeSettings = null;
  if (refreshTimer) clearTimeout(refreshTimer);
  refreshTimer = null;
  refreshGeneration = 0;
  for (const timer of toastTimers.values()) clearTimeout(timer);
  toastTimers.clear();
  store.setState({ ...initialState(), loading: false });
}