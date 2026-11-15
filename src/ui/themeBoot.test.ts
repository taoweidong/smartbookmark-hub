import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// public/theme-boot.js 是三个入口 HTML 在 React 水合前内联执行的首屏主题预设脚本。
// 这里读取源码在受控沙箱中求值，验证镜像/chrome.storage/system/默认 四条读取路径
// 与各级异常兜底（v3 S12 曾由两套沙箱分别管辖，残留 #6 合并为这一套）。
const source = readFileSync(resolve(import.meta.dirname, '../../public/theme-boot.js'), 'utf8');

function makeSandbox(
  options: {
    mirror?: string;
    storedTheme?: unknown;
    prefersLight?: boolean;
    mirrorThrows?: boolean;
    noChrome?: boolean;
    chromeGetterThrows?: boolean;
    getThrows?: boolean;
    noMatchMedia?: boolean;
    rawResult?: Record<string, unknown> | null | undefined;
  } = {},
) {
  const classes = new Set<string>(['dark']);
  // mirror 用可变容器，供「重复执行」用例在同一沙箱里先后写入不同镜像
  const mirror = { value: options.mirror ?? null };
  const mediaQuery = { matches: options.prefersLight ?? false };
  const classList = {
    remove: (...names: string[]) => names.forEach((name) => classes.delete(name)),
    add: (...names: string[]) => names.forEach((name) => classes.add(name)),
  };
  const localStorage = {
    getItem: (key: string) => {
      if (options.mirrorThrows) throw new Error('SecurityError');
      return key === 'sbh:theme' ? mirror.value : null;
    },
  };
  const chrome = {
    storage: {
      local: {
        get: (_keys: string[], callback: (result: Record<string, unknown> | null) => void) => {
          if (options.getThrows) throw new Error('storage 故障');
          callback(
            options.rawResult !== undefined
              ? options.rawResult
              : {
                  'sbh:settings': options.storedTheme === undefined ? undefined : { theme: options.storedTheme },
                },
          );
        },
      },
    },
  };
  // 脚本只通过 window.chrome 访问扩展 API；getter 抛错模拟「访问 chrome 本身就失败」的环境
  const sandboxWindow: Record<string, unknown> = {
    matchMedia: options.noMatchMedia ? undefined : () => mediaQuery,
  };
  if (options.chromeGetterThrows) {
    Object.defineProperty(sandboxWindow, 'chrome', {
      get() {
        throw new Error('chrome API 不可用');
      },
    });
  } else {
    sandboxWindow.chrome = options.noChrome ? undefined : chrome;
  }
  const run = new Function('localStorage', 'document', 'window', 'chrome', source);
  const exec = () => run(localStorage, { documentElement: { classList } }, sandboxWindow, chrome);
  return { exec, classes, mirror };
}

function boot(options?: Parameters<typeof makeSandbox>[0]): string[] {
  const { exec, classes } = makeSandbox(options);
  exec();
  return [...classes];
}

describe('theme-boot 首屏主题预设', () => {
  it('优先读同步镜像：light 首屏即 light，不闪深色', () => {
    expect(boot({ mirror: 'light' })).toEqual(['light']);
    expect(boot({ mirror: 'dark', storedTheme: 'light' })).toEqual(['dark']);
  });

  it('无镜像时读 chrome.storage 的设置（首次启动兜底）', () => {
    expect(boot({ storedTheme: 'light' })).toEqual(['light']);
    expect(boot({ storedTheme: 'dark' })).toEqual(['dark']);
  });

  it('system 跟随系统偏好', () => {
    expect(boot({ storedTheme: 'system', prefersLight: true })).toEqual(['light']);
    expect(boot({ storedTheme: 'system', prefersLight: false })).toEqual(['dark']);
  });

  it('镜像与存储全空时回退 dark，不抛错', () => {
    expect(boot({})).toEqual(['dark']);
  });

  it('system 镜像同步解析，不必等异步存储（v3 S1）', () => {
    expect(boot({ mirror: 'system', prefersLight: true })).toEqual(['light']);
    expect(boot({ mirror: 'system', prefersLight: false })).toEqual(['dark']);
  });

  it('镜像非法值不被采信，改走存储与默认', () => {
    expect(boot({ mirror: 'neon', storedTheme: 'light' })).toEqual(['light']);
    expect(boot({ mirror: 'neon' })).toEqual(['dark']);
  });

  it('localStorage 抛异常时降级到存储路径', () => {
    expect(boot({ mirrorThrows: true, storedTheme: 'light' })).toEqual(['light']);
    expect(boot({ mirrorThrows: true })).toEqual(['dark']);
  });

  it('chrome API 缺失（网页预览）时回退 dark，不抛错', () => {
    expect(boot({ noChrome: true })).toEqual(['dark']);
  });

  it('storage.get 抛异常时回退 dark，不抛错', () => {
    expect(boot({ getThrows: true })).toEqual(['dark']);
  });

  it('存储结果为 null 或缺字段/非法 theme 时回退 dark', () => {
    expect(boot({ rawResult: null })).toEqual(['dark']);
    expect(boot({ rawResult: {} })).toEqual(['dark']);
    expect(boot({ rawResult: { 'sbh:settings': null } })).toEqual(['dark']);
    expect(boot({ storedTheme: 42 })).toEqual(['dark']);
    expect(boot({ storedTheme: 'neon' })).toEqual(['dark']);
  });

  it('matchMedia 缺失时 system 兜底 dark', () => {
    expect(boot({ storedTheme: 'system', noMatchMedia: true })).toEqual(['dark']);
    expect(boot({ mirror: 'system', noMatchMedia: true })).toEqual(['dark']);
  });

  it('回调内读取设置抛错时兜底 dark，不向外冒泡', () => {
    expect(
      boot({
        rawResult: {
          get 'sbh:settings'() {
            throw new Error('损坏的设置');
          },
        },
      }),
    ).toEqual(['dark']);
  });

  it('访问 window.chrome 本身抛错时被外层 catch 兜住', () => {
    expect(boot({ chromeGetterThrows: true })).toEqual(['dark']);
  });

  it('重复执行不残留上一个主题类', () => {
    const { exec, classes, mirror } = makeSandbox();
    mirror.value = 'dark';
    exec();
    expect([...classes]).toEqual(['dark']);
    mirror.value = 'light';
    exec();
    expect([...classes]).toEqual(['light']);
  });
});
