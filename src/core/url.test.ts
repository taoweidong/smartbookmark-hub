import { describe, expect, it } from 'vitest';
import { healthKey } from './cache';
import { canonicalUrl, displayUrl, faviconUrl, hostOf, isHttpUrl, letterAvatar } from './url';

describe('canonicalUrl', () => {
  it('小写化协议与主机、去掉默认端口、hash 与跟踪参数并排序 query', () => {
    expect(
      canonicalUrl('https://Example.com:443/Path/?utm_source=x&b=2&a=1#frag'),
    ).toBe('https://example.com/Path?a=1&b=2');
  });

  it('保留非默认端口与路径大小写', () => {
    expect(canonicalUrl('https://example.com:8443/Case/Sensitive')).toBe(
      'https://example.com:8443/Case/Sensitive',
    );
  });

  it('去掉末尾斜杠但保留根路径', () => {
    expect(canonicalUrl('https://example.com/a/')).toBe('https://example.com/a');
    expect(canonicalUrl('https://example.com/')).toBe('https://example.com/');
  });

  it('ignoreWww 开关控制 www 归一化', () => {
    expect(canonicalUrl('https://www.example.com/a', { ignoreWww: true })).toBe(
      'https://example.com/a',
    );
    expect(canonicalUrl('https://www.example.com/a', { ignoreWww: false })).toBe(
      'https://www.example.com/a',
    );
  });

  it('剔除常见跟踪参数', () => {
    const url = 'https://site.com/p?fbclid=abc&spm=1.2&ref=home&id=7&gclid=x&share_token=y';
    expect(canonicalUrl(url)).toBe('https://site.com/p?id=7');
  });

  it('非 http(s) 协议原样小写返回', () => {
    expect(canonicalUrl('chrome://Settings/')).toBe('chrome://settings/');
    expect(canonicalUrl('file:///tmp/a.txt')).toBe('file:///tmp/a.txt');
  });

  it('非法 URL 不抛异常', () => {
    expect(canonicalUrl('not a url')).toBe('not a url');
  });

  it('同一文档的跟踪链接归一化后相等', () => {
    expect(canonicalUrl('https://github.com/a/b?utm_source=wechat')).toBe(
      canonicalUrl('https://github.com/a/b'),
    );
  });
});

describe('URL 辅助函数', () => {
  it('isHttpUrl 只接受 http/https', () => {
    expect(isHttpUrl('https://a.com')).toBe(true);
    expect(isHttpUrl('http://a.com')).toBe(true);
    expect(isHttpUrl('chrome://newtab')).toBe(false);
    expect(isHttpUrl('javascript:void(0)')).toBe(false);
  });

  it('hostOf 提取小写主机名', () => {
    expect(hostOf('https://WWW.Example.com/a')).toBe('www.example.com');
    expect(hostOf('bad')).toBe('');
  });

  it('displayUrl 去掉协议与 www 并截断长路径', () => {
    expect(displayUrl('https://www.example.com/')).toBe('example.com');
    expect(displayUrl('https://example.com/a/b')).toBe('example.com/a/b');
    expect(displayUrl(`https://example.com/${'x'.repeat(60)}`)).toContain('…');
  });

  it('letterAvatar 给出稳定首字母与色相', () => {
    const a = letterAvatar('github.com');
    expect(a.letter).toBe('G');
    expect(letterAvatar('github.com').hue).toBe(a.hue);
    expect(a.hue).toBeGreaterThanOrEqual(0);
    expect(a.hue).toBeLessThan(360);
  });

  it('letterAvatar 去掉 www 前缀，空串回退问号', () => {
    expect(letterAvatar('www.zhihu.com').letter).toBe('Z');
    expect(letterAvatar('')).toEqual({ letter: '?', hue: 0 });
  });
});

describe('faviconUrl', () => {
  it('无扩展运行时返回空串（调用方走字母色块兜底）', () => {
    expect(faviconUrl('https://a.com/')).toBe('');
  });
});

describe('displayUrl 边界', () => {
  it('非 http(s) 原样返回', () => {
    expect(displayUrl('chrome://extensions/')).toBe('chrome://extensions/');
  });
});

describe('路径百分号编码语义（v3 S10）', () => {
  it('编码的分隔符不与真实分隔符归一化成同一结果', () => {
    expect(canonicalUrl('https://a.com/%2F')).not.toBe(canonicalUrl('https://a.com/'));
    expect(canonicalUrl('https://a.com/a%2Fb')).not.toBe(canonicalUrl('https://a.com/a/b'));
    expect(canonicalUrl('https://a.com/%2F')).toBe('https://a.com/%2F');
    expect(canonicalUrl('https://a.com/a%2Fb')).toBe('https://a.com/a%2Fb');
  });

  it('healthKey 随之区分，健康状态不再串读', () => {
    expect(healthKey('https://a.com/%2F')).not.toBe(healthKey('https://a.com/'));
    expect(healthKey('https://a.com/a%2Fb')).not.toBe(healthKey('https://a.com/a/b'));
  });

  it('尾斜杠与空格归一化等既有语义不变', () => {
    expect(canonicalUrl('https://a.com/a/')).toBe(canonicalUrl('https://a.com/a'));
    expect(canonicalUrl('https://a.com/')).toBe('https://a.com/');
    expect(canonicalUrl('https://a.com/a b')).toBe(canonicalUrl('https://a.com/a%20b'));
    expect(canonicalUrl('https://a.com/中文')).toBe(canonicalUrl('https://a.com/%E4%B8%AD%E6%96%87'));
  });
});

describe('host 末尾点（v3 S11）', () => {
  it('FQDN 末尾点与裸域名视为同一 host', () => {
    expect(hostOf('https://example.com./a')).toBe('example.com');
    expect(canonicalUrl('https://example.com./a')).toBe(canonicalUrl('https://example.com/a'));
    expect(canonicalUrl('https://www.example.com./a', { ignoreWww: true })).toBe('https://example.com/a');
  });
});