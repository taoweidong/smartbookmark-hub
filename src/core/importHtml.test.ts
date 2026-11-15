import { describe, expect, it } from 'vitest';
import { bookmarkService, findNode } from './bookmarks';
import { toJsonBackup, toNetscapeHtml } from './exportHtml';
import { importHtml, parseJsonBackup, parseNetscapeHtml } from './importHtml';
import type { BookmarkNode } from './types';

describe('parseNetscapeHtml 结构解析', () => {
  it('解析多层嵌套并为文件夹子节点编排 index', () => {
    const html = `<!DOCTYPE NETSCAPE-Bookmark-file-1><DL><p>
      <DT><H3 ADD_DATE="1700000000">外层</H3>
      <DL><p>
        <DT><A HREF="https://outer.example.com/" ADD_DATE="1700000001">外页</A>
        <DT><H3>内层</H3>
        <DL><p>
          <DT><A HREF="https://inner.example.com/">内页</A>
        </DL><p>
      </DL><p>
      <DT><A HREF="https://top.example.com/">顶层页</A>
    </DL><p>`;
    const parsed = parseNetscapeHtml(html);
    expect(parsed.folders).toBe(2);
    expect(parsed.bookmarks).toBe(3);
    expect(parsed.tree).toHaveLength(2);

    const outer = parsed.tree[0];
    expect(outer.title).toBe('外层');
    expect(outer.dateAdded).toBe(1700000000 * 1000);
    expect(outer.children?.map((node) => node.index)).toEqual([0, 1]);
    expect(outer.children?.[0].title).toBe('外页');
    expect(outer.children?.[0].dateAdded).toBe(1700000001 * 1000);
    const inner = outer.children![1];
    expect(inner.title).toBe('内层');
    expect(inner.children?.[0].url).toBe('https://inner.example.com/');
    expect(parsed.tree[1].title).toBe('顶层页');
  });

  it('保留非可执行 scheme 的绝对链接，丢弃可执行 scheme、相对路径与空 href', () => {
    const html = `<DL><p>
      <DT><A HREF="ftp://files.example.com/">FTP</A>
      <DT><A HREF="javascript:void(0)">脚本</A>
      <DT><A HREF="chrome://settings/">内部页</A>
      <DT><A HREF="file:///C:/a.txt">本地文件</A>
      <DT><A HREF="">空链接</A>
      <DT><A HREF="/relative/path">相对路径</A>
      <DT><A HREF="https://secure.example.com/">HTTPS 保留</A>
    </DL><p>`;
    const parsed = parseNetscapeHtml(html);
    expect(parsed.bookmarks).toBe(4);
    expect(parsed.tree.map((node) => node.url)).toEqual([
      'ftp://files.example.com/',
      'chrome://settings/',
      'file:///C:/a.txt',
      'https://secure.example.com/',
    ]);
  });

  it('空字符串输入返回零计数与空树', () => {
    expect(parseNetscapeHtml('')).toEqual({ folders: 0, bookmarks: 0, tree: [] });
  });

  it('缺失 ADD_DATE 时回退到当前时间', () => {
    const before = Date.now();
    const parsed = parseNetscapeHtml(`<DL><p>
      <DT><H3>无日期文件夹</H3>
      <DL><p><DT><A HREF="https://nodate.example.com/">无日期页</A></DL><p>
    </DL><p>`);
    const after = Date.now();
    const folder = parsed.tree[0];
    expect(folder.dateAdded).toBeGreaterThanOrEqual(before);
    expect(folder.dateAdded).toBeLessThanOrEqual(after);
    const link = folder.children![0];
    expect(link.dateAdded).toBeGreaterThanOrEqual(before);
    expect(link.dateAdded).toBeLessThanOrEqual(after);
  });

  it('非法 ADD_DATE 回退到当前时间而不是 NaN', () => {
    const parsed = parseNetscapeHtml('<DL><p><DT><A HREF="https://bad-date.example.com/" ADD_DATE="abc">页</A></DL><p>');
    expect(Number.isFinite(parsed.tree[0].dateAdded)).toBe(true);
  });

  it('标题为空或纯空白时用 href 兜底，文件夹用默认名', () => {
    const parsed = parseNetscapeHtml(`<DL><p>
      <DT><A HREF="https://fallback.example.com/path"></A>
      <DT><A HREF="https://blank.example.com/">   </A>
      <DT><H3>  </H3>
      <DL><p></DL><p>
    </DL><p>`);
    expect(parsed.tree[0].title).toBe('https://fallback.example.com/path');
    expect(parsed.tree[1].title).toBe('https://blank.example.com/');
    expect(parsed.tree[2].title).toBe('未命名文件夹');
  });

  it('每次解析重新编号临时 id', () => {
    const html = '<DL><p><DT><A HREF="https://seq.example.com/">页</A></DL><p>';
    const first = parseNetscapeHtml(html);
    const second = parseNetscapeHtml(html);
    expect(first.tree[0].id).toBe(second.tree[0].id);
  });
});

describe('importHtml 入库', () => {
  it('创建根文件夹并递归创建全部子节点，返回准确计数', async () => {
    const html = `<!DOCTYPE NETSCAPE-Bookmark-file-1><DL><p>
      <DT><H3>导入文件夹</H3>
      <DL><p>
        <DT><A HREF="https://one.example.com/">一</A>
        <DT><A HREF="https://two.example.com/">二</A>
      </DL><p>
    </DL><p>`;
    const result = await importHtml(html, '测试导入根');
    expect(result).toEqual({ created: 4, folders: 1 });

    const tree = await bookmarkService.getTree();
    const bar = findNode(tree, '1')!;
    const root = bar.children!.find((node) => node.title === '测试导入根')!;
    expect(root.url).toBeUndefined();
    expect(root.children).toHaveLength(1);
    const folder = root.children![0];
    expect(folder.title).toBe('导入文件夹');
    expect(folder.children?.map((node) => node.url)).toEqual([
      'https://one.example.com/',
      'https://two.example.com/',
    ]);
    expect(folder.children?.every((node) => node.parentId === folder.id)).toBe(true);
  });

  it('支持指定 parentId 导入到书签栏以外', async () => {
    const html = '<DL><p><DT><A HREF="https://elsewhere.example.com/">别处</A></DL><p>';
    const result = await importHtml(html, '其他导入', '2');
    expect(result.created).toBe(2);
    const tree = await bookmarkService.getTree();
    const other = findNode(tree, '2')!;
    const root = other.children!.find((node) => node.title === '其他导入')!;
    expect(root.children?.[0].url).toBe('https://elsewhere.example.com/');
  });

  it('无可导入内容时 reject 且不创建根文件夹', async () => {
    await expect(importHtml('<html><body>空</body></html>', '空根')).rejects.toThrow('没有可导入的书签');
    const tree = await bookmarkService.getTree();
    expect(findNode(tree, '1')!.children!.some((node) => node.title === '空根')).toBe(false);
  });

  it('仅含非法协议链接时同样 reject', async () => {
    const html = '<DL><p><DT><A HREF="javascript:alert(1)">恶意</A></DL><p>';
    await expect(importHtml(html, '非法根')).rejects.toThrow('仅接受非可执行 scheme 的绝对链接');
  });
});

describe('parseJsonBackup 校验', () => {
  it('拒绝错误的 format 标记', () => {
    expect(() => parseJsonBackup(JSON.stringify({ format: 'other-app', tree: [] }))).toThrow(
      '不是 SmartBookmark Hub 的 JSON 备份文件',
    );
  });

  it('拒绝 tree 非数组的备份', () => {
    expect(() => parseJsonBackup(JSON.stringify({ format: 'smartbookmark-hub', tree: { id: '1' } }))).toThrow(
      '不是 SmartBookmark Hub 的 JSON 备份文件',
    );
    expect(() => parseJsonBackup(JSON.stringify({ format: 'smartbookmark-hub' }))).toThrow(
      '不是 SmartBookmark Hub 的 JSON 备份文件',
    );
  });

  it('非法 JSON 文本直接抛错', () => {
    expect(() => parseJsonBackup('{broken')).toThrow();
  });

  it('过滤脏 tags：非数组、空数组、混入非字符串项全部丢弃', () => {
    const text = JSON.stringify({
      format: 'smartbookmark-hub',
      tree: [],
      tags: {
        good: ['工作', '重要'],
        str: '不是数组',
        empty: [],
        mixed: ['合法', 42],
        nested: [['嵌套']],
        nil: null,
      },
    });
    expect(parseJsonBackup(text).tags).toEqual({ good: ['工作', '重要'] });
  });

  it('tags 缺失或形状非法时返回空映射', () => {
    const base = { format: 'smartbookmark-hub', tree: [] };
    expect(parseJsonBackup(JSON.stringify(base)).tags).toEqual({});
    expect(parseJsonBackup(JSON.stringify({ ...base, tags: 'dirty' })).tags).toEqual({});
    expect(parseJsonBackup(JSON.stringify({ ...base, tags: null })).tags).toEqual({});
  });

  it('合法备份原样返回树与标签', () => {
    const tree = [{ id: 'n1', title: '页', url: 'https://keep.example.com/' }];
    const tags = { n1: ['保留'] };
    const parsed = parseJsonBackup(JSON.stringify({ format: 'smartbookmark-hub', tree, tags }));
    expect(parsed.tree).toEqual(tree);
    expect(parsed.tags).toEqual(tags);
  });
});
describe('JSON 节点逐项校验（v2 R4.5）', () => {
  it('拒绝节点形状非法的备份，杜绝部分导入', () => {
    for (const broken of [
      '{"format":"smartbookmark-hub","tree":[null]}',
      '{"format":"smartbookmark-hub","tree":[{"title":5}]}',
      '{"format":"smartbookmark-hub","tree":[{"title":"x","url":"javascript:alert(1)"}]}',
      '{"format":"smartbookmark-hub","tree":[{"title":"x","url":"data:text/html,<script>"}]}',
      '{"format":"smartbookmark-hub","tree":[{"title":"x","children":[null]}]}',
      '{"format":"smartbookmark-hub","tree":[{"title":"x","children":"not-array"}]}',
    ]) {
      expect(() => parseJsonBackup(broken)).toThrow('备份文件节点数据损坏');
    }
  });

  it('合法嵌套备份通过校验', () => {
    const parsed = parseJsonBackup(
      JSON.stringify({
        format: 'smartbookmark-hub',
        tree: [{ id: 'a', title: '目录', children: [{ id: 'b', title: '页', url: 'https://ok.example.com/' }] }],
        tags: { b: ['t'] },
      }),
    );
    expect(parsed.tree).toHaveLength(1);
    expect(parsed.tree[0].children).toHaveLength(1);
    expect(parsed.tags).toEqual({ b: ['t'] });
  });
});

describe('导出与导入的 scheme 契约对齐（v3 S10）', () => {
  it('含 chrome:// 与 file:// 的树经 JSON 备份往返后原样恢复', () => {
    const tree: BookmarkNode[] = [
      {
        id: 'f',
        title: '本地与内置',
        children: [
          { id: 'c1', title: '设置页', url: 'chrome://settings/' },
          { id: 'c2', title: '本地文件', url: 'file:///C:/a.txt' },
          { id: 'c3', title: '普通页', url: 'https://ok.example.com/' },
        ],
      },
    ];
    const parsed = parseJsonBackup(toJsonBackup(tree, { c1: ['内置'] }));
    expect(parsed.tree).toEqual(tree);
    expect(parsed.tags).toEqual({ c1: ['内置'] });
  });

  it('可执行 scheme 仍被整体拒绝，不因放宽白名单而漏网', () => {
    for (const url of [
      'javascript:alert(1)',
      'JaVaScRiPt:alert(1)',
      '  javascript:alert(1)',
      // URL 解析器在任意位置剔除 \t\n\r，`java\tscript:` 等价于 `javascript:`
      'java\tscript:alert(1)',
      'ja\nvascript:alert(1)',
      'da\tta:text/html,<script>',
      'data\t:text/html,<script>',
      'data:text/html,<script>',
      'vbscript:msgbox(1)',
    ]) {
      expect(() => parseJsonBackup(toJsonBackup([{ id: 'x', title: '危险', url }]))).toThrow(
        '备份文件节点数据损坏',
      );
    }
  });

  it('含 chrome:// 与 file:// 的树经 HTML 备份往返后原样恢复', async () => {
    const tree: BookmarkNode[] = [
      {
        id: 'f',
        title: '本地与内置',
        children: [
          { id: 'c1', title: '设置页', url: 'chrome://settings/' },
          { id: 'c2', title: '本地文件', url: 'file:///C:/a.txt' },
          { id: 'c3', title: '普通页', url: 'https://ok.example.com/' },
        ],
      },
    ];
    await importHtml(toNetscapeHtml(tree), 'HTML 往返');
    const actual = await bookmarkService.getTree();
    const root = findNode(actual, '1')!.children!.find((node) => node.title === 'HTML 往返')!;
    const folderNode = root.children![0];
    expect(folderNode.title).toBe('本地与内置');
    expect(folderNode.children?.map((node) => node.url)).toEqual([
      'chrome://settings/',
      'file:///C:/a.txt',
      'https://ok.example.com/',
    ]);
  });
});
