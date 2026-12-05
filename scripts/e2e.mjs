import { createServer } from 'node:http';
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

// 品牌版 Chrome 自 M137 起忽略 --load-extension，必须用 Playwright 自带的 Chromium。
function resolveChromium() {
  if (process.env.SBH_CHROME_PATH) return process.env.SBH_CHROME_PATH;
  const bundled = chromium.executablePath();
  if (existsSync(bundled)) return bundled;
  const registry =
    process.env.PLAYWRIGHT_BROWSERS_PATH ||
    (process.platform === 'win32'
      ? resolve(process.env.LOCALAPPDATA ?? resolve(homedir(), 'AppData/Local'), 'ms-playwright')
      : process.platform === 'darwin'
        ? resolve(homedir(), 'Library/Caches/ms-playwright')
        : resolve(homedir(), '.cache/ms-playwright'));
  const candidates = existsSync(registry)
    ? readdirSync(registry)
        .filter((name) => /^chromium-\d+$/.test(name))
        .sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1]))
    : [];
  for (const name of candidates) {
    for (const rel of [
      'chrome-win64/chrome.exe',
      'chrome-win/chrome.exe',
      'chrome-linux/chrome',
      'chrome-mac/Chromium.app/Contents/MacOS/Chromium',
      'chrome-mac-arm64/Chromium.app/Contents/MacOS/Chromium',
    ]) {
      const candidate = resolve(registry, name, rel);
      if (existsSync(candidate)) return candidate;
    }
  }
  throw new Error('未找到可加载扩展的 Chromium，请先运行 npx playwright install chromium');
}

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dist = resolve(root, 'dist');
const shots = resolve(root, 'test-results');

// E2E 加载的是 dist 产物：默认先构建，避免拿陈旧产物验证出假绿
if (process.env.SBH_SKIP_BUILD !== '1') {
  process.stdout.write('构建扩展产物（SBH_SKIP_BUILD=1 可跳过）…\n');
  const built = spawnSync('npm run build', { cwd: root, stdio: 'inherit', shell: true });
  if (built.status !== 0) {
    process.stderr.write('构建失败，E2E 中止\n');
    process.exit(built.status ?? 1);
  }
}

await mkdir(shots, { recursive: true });

const failures = [];
const consoleErrors = [];
let passed = 0;

function check(name, condition, extra = '') {
  if (condition) {
    passed += 1;
    process.stdout.write(`  PASS  ${name}\n`);
  } else {
    failures.push(name);
    process.stdout.write(`  FAIL  ${name} ${extra}\n`);
  }
}

const server = createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', '*');
  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }
  const send = (status) => {
    res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end(req.method === 'HEAD' ? undefined : `status ${status}`);
  };
  if (url.pathname === '/gone') return send(404);
  if (url.pathname === '/forbidden') return send(403);
  if (url.pathname === '/slow') return setTimeout(() => send(200), 6000);
  if (url.pathname === '/redirect') {
    res.writeHead(302, { Location: '/ok' });
    res.end();
    return;
  }
  return send(200);
});
await new Promise((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
const port = server.address().port;
const base = `http://127.0.0.1:${port}`;

const fixtureHtml = `<!DOCTYPE NETSCAPE-Bookmark-file-1>
<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">
<TITLE>Bookmarks</TITLE>
<H1>Bookmarks</H1>
<DL><p>
    <DT><H3 ADD_DATE="1700000000">工作</H3>
    <DL><p>
        <DT><A HREF="${base}/ok" ADD_DATE="1700000001">项目看板</A>
        <DT><A HREF="${base}/gone" ADD_DATE="1700000002">已下线文档</A>
        <DT><A HREF="${base}/forbidden" ADD_DATE="1700000003">内网门禁</A>
    </DL><p>
    <DT><H3 ADD_DATE="1700000000">学习</H3>
    <DL><p>
        <DT><A HREF="${base}/ok" ADD_DATE="1700000004">课程主页</A>
        <DT><A HREF="${base}/slow" ADD_DATE="1700000005">慢速站点</A>
        <DT><A HREF="${base}/redirect" ADD_DATE="1700000006">跳转站点</A>
    </DL><p>
    <DT><H3 ADD_DATE="1700000000">工具</H3>
    <DL><p>
        <DT><A HREF="${base}/ok?utm_source=e2e" ADD_DATE="1700000007">项目看板</A>
        <DT><A HREF="${base}/ok" ADD_DATE="1700000008">在线工具</A>
    </DL><p>
    <DT><H3 ADD_DATE="1700000000">空目录</H3>
    <DL><p>
        <DT><H3 ADD_DATE="1700000000">嵌套空</H3>
        <DL><p>
        </DL><p>
    </DL><p>
</DL><p>`;
const fixturePath = resolve(shots, 'fixture-bookmarks.html');
await writeFile(fixturePath, fixtureHtml, 'utf8');

const profile = await mkdtemp(resolve(tmpdir(), 'sbh-e2e-'));
const executablePath = resolveChromium();
process.stdout.write(`Chromium: ${executablePath}\n`);
const context = await chromium.launchPersistentContext(profile, {
  executablePath,
  headless: false,
  viewport: { width: 1280, height: 800 },
  args: [`--disable-extensions-except=${dist}`, `--load-extension=${dist}`, '--no-first-run', '--no-default-browser-check'],
});

context.on('page', (page) => {
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(`${page.url()} :: ${message.text()}`);
  });
  page.on('pageerror', (error) => consoleErrors.push(`${page.url()} :: ${error.message}`));
});

async function shot(page, name) {
  await page.screenshot({ path: resolve(shots, `${name}.png`), fullPage: false });
}

async function noOverflow(page, name) {
  const report = await page.evaluate(() => {
    const horizontal = document.documentElement.scrollWidth - document.documentElement.clientWidth;
    const clipped = [];
    for (const el of document.querySelectorAll('*')) {
      if (el === document.documentElement || el === document.body) continue;
      const cls = typeof el.className === 'string' ? el.className : '';
      // 文本行截断（clamp-1/2）是设计意图，不是可达性缺陷
      if (cls.includes('clamp')) continue;
      const overflowY = getComputedStyle(el).overflowY;
      if (overflowY !== 'hidden' && overflowY !== 'clip') continue;
      if (el.clientHeight <= 0) continue;
      const delta = el.scrollHeight - el.clientHeight;
      if (delta > 1) {
        const id = el.id ? `#${el.id}` : '';
        const head = cls.split(/\s+/)[0] ?? '';
        clipped.push(`${el.tagName.toLowerCase()}${id}${head ? `.${head}` : ''} 裁掉 ${delta}px`);
      }
    }
    return { horizontal, clipped: clipped.slice(0, 6) };
  });
  check(`${name} 无横向溢出`, report.horizontal <= 1, `overflow=${report.horizontal}`);
  // overflow:hidden 容器比内容矮＝内容被吞且无法滚动到达，textContent 断言查不出来
  check(`${name} 无纵向裁切`, report.clipped.length === 0, report.clipped.join(' | '));
}

try {
  process.stdout.write('等待扩展 service worker…\n');
  const sw = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker', { timeout: 20000 }));
  const extensionId = new URL(sw.url()).host;
  const hub = `chrome-extension://${extensionId}/newtab.html`;
  const options = `chrome-extension://${extensionId}/options.html`;
  const popup = `chrome-extension://${extensionId}/popup.html`;
  process.stdout.write(`扩展 ID ${extensionId}\n`);

  // ---------- 导入夹具 ----------
  process.stdout.write('\n[1] 备份页导入 HTML 夹具\n');
  const page = await context.newPage();
  await page.goto(`${options}#backup`);
  await page.getByRole('button', { name: '选择 HTML 文件' }).waitFor();
  await page.locator('input[aria-label="选择 HTML 书签文件"]').setInputFiles(fixturePath);
  await page.getByText('已解析 fixture-bookmarks.html').waitFor();
  await page.getByRole('button', { name: '预览并导入' }).click();
  await page.getByRole('button', { name: '开始导入' }).click();
  await page.getByText('导入完成').waitFor({ timeout: 15000 });
  check('HTML 导入成功提示', true);

  // ---------- 导出 ----------
  process.stdout.write('\n[2] 导出标准 HTML\n');
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: /导出 HTML/ }).click();
  const download = await downloadPromise;
  const exportPath = resolve(shots, 'exported.html');
  await download.saveAs(exportPath);
  const exported = await readFile(exportPath, 'utf8');
  check('导出含 Netscape DOCTYPE', exported.includes('<!DOCTYPE NETSCAPE-Bookmark-file-1>'));
  check('导出含导入的书签', exported.includes('项目看板') && exported.includes(`${base}/gone`));
  check('导出含书签栏标记', exported.includes('PERSONAL_TOOLBAR_FOLDER="true"'));

  // ---------- 首屏主题预设 ----------
  process.stdout.write('\n[2.5] 首屏主题预设（theme-boot）\n');
  // 模拟真实浅色用户：chrome.storage 有设置 + 本地有同步镜像
  // （SW 会空闲终止，长句柄 evaluate 不可靠；改用存活的主页面写存储）
  await page.evaluate(async () => {
    const current = await chrome.storage.local.get('sbh:settings');
    const settings = current['sbh:settings'] ?? {};
    await chrome.storage.local.set({ 'sbh:settings': { ...settings, theme: 'light' } });
  });
  process.stdout.write('seed readback: ' + JSON.stringify(await page.evaluate(() => chrome.storage.local.get('sbh:settings'))) + String.fromCharCode(10));
  const themed = await context.newPage();
  await themed.addInitScript(() => {
    localStorage.setItem('sbh:theme', 'light');
    // 只断言最终 class 会漏掉「light → dark → light」的水合闪烁，这里记录整段序列
    window.__classLog = [];
    let last = null;
    let attached = false;
    const record = () => {
      const el = document.documentElement;
      if (!el || el.className === last) return;
      last = el.className;
      window.__classLog.push(el.className);
    };
    const tick = () => {
      record();
      if (!attached && document.documentElement) {
        attached = true;
        new MutationObserver(record).observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  await themed.goto(hub);
  await themed.waitForTimeout(1200);
  const bootState = await themed.evaluate(async () => {
    const stored = await chrome.storage.local.get('sbh:settings');
    return {
      cls: document.documentElement.className,
      classLog: window.__classLog,
      mirror: localStorage.getItem('sbh:theme'),
      storedTheme: stored['sbh:settings']?.theme ?? null,
    };
  });
  check('浅色用户首屏即 light，不闪深色', bootState.cls.includes('light'), JSON.stringify(bootState));
  check(
    '首屏主题序列无 dark 中间态（水合不覆盖预设）',
    bootState.classLog.length > 0 && !bootState.classLog.some((cls) => cls.includes('dark')),
    JSON.stringify(bootState.classLog),
  );
  await themed.close();

  // ---------- 首页 ----------
  process.stdout.write('\n[3] 首页文件夹展示与页签\n');
  await page.goto(hub);
  await page.getByRole('heading', { name: /好|夜深了/ }).first().waitFor();
  await page.getByRole('button', { name: '选择文件夹' }).first().click();
  const dialog = page.getByRole('dialog', { name: /选择文件夹/ });
  await dialog.waitFor();
  for (const name of ['工作', '学习', '工具']) {
    await dialog.getByRole('checkbox', { name: new RegExp(`^${name}`) }).first().click();
  }
  await dialog.getByRole('button', { name: '保存到页签' }).click();
  await page.getByRole('heading', { name: '工作', exact: true }).waitFor();
  check('首页展示勾选的工作文件夹', true);
  check('首页展示学习文件夹', await page.getByRole('heading', { name: '学习', exact: true }).isVisible());
  check('首页卡片渲染书签', await page.getByRole('button', { name: '打开 项目看板' }).first().isVisible());
  // 首页书签必须开新标签页：原地打开会直接替换掉用户正在看的首页
  const cardOpened = context.waitForEvent('page');
  await page.getByRole('button', { name: '打开 项目看板' }).first().click();
  const cardTarget = await cardOpened;
  await cardTarget.waitForLoadState('domcontentloaded');
  check('首页书签在新标签页打开', cardTarget.url().startsWith(base));
  check('首页未被原地替换', page.url() === hub);
  await cardTarget.close();
  await noOverflow(page, '首页 1280');
  await shot(page, 'newtab-1280');

  // 首屏空间：顶部只留命令栏 + 页签栏，问候/摘要/统计收敛为单行概览
  const firstScreen = await page.evaluate(() => {
    const header = document.querySelector('header');
    const card = document.querySelector('.bookmark-card');
    const overview = document.querySelector('[data-sbh-context]');
    return {
      headerHeight: header ? Math.round(header.getBoundingClientRect().height) : 0,
      overviewHeight: overview ? Math.round(overview.getBoundingClientRect().height) : 0,
      firstCardY: card ? Math.round(card.getBoundingClientRect().top) : -1,
      viewBar: Boolean(document.getElementById('sbh-view-bar')),
    };
  });
  check(
    '视图栏默认收起，顶部高度收敛',
    !firstScreen.viewBar && firstScreen.headerHeight <= 100,
    JSON.stringify(firstScreen),
  );
  check(
    '问候与页签摘要收敛为单行概览',
    firstScreen.overviewHeight > 0 && firstScreen.overviewHeight <= 40,
    JSON.stringify(firstScreen),
  );
  check(
    '1280×800 首张卡片落在首屏上半部',
    firstScreen.firstCardY >= 0 && firstScreen.firstCardY <= 200,
    JSON.stringify(firstScreen),
  );

  // ---------- 常用网站组 ----------
  // 放在独立的「快捷」页签里验证：默认页签保持没有分组，上面的首屏预算才代表存量用户的形态
  process.stdout.write('\n[3.5] 常用网站组：标记、排布与快速打开\n');
  await page.getByRole('button', { name: '新建页签' }).click();
  await page.getByRole('dialog', { name: '新建页签' }).getByLabel('页签名称').fill('快捷');
  await page.getByRole('button', { name: '创建并选择文件夹' }).click();
  await page.getByRole('dialog', { name: /选择文件夹/ }).getByRole('button', { name: '取消' }).click();
  await page.getByRole('button', { name: '管理常用网站组' }).click();
  const groupDialog = page.getByRole('dialog', { name: '常用网站组' });
  await groupDialog.waitFor();
  await groupDialog.getByLabel('新分组名称').fill('开发');
  await groupDialog.getByRole('button', { name: '新建' }).click();
  // 先按文件夹浏览（不靠搜索）：导入的文件夹挂在「备份恢复 …」目录下，按路径尾段定位选项
  const folderSelect = groupDialog.getByLabel('按文件夹浏览');
  const workFolder = (await folderSelect.locator('option').allTextContents()).find((text) => text.endsWith('工作'));
  await folderSelect.selectOption({ label: workFolder });
  await groupDialog.getByRole('checkbox', { name: /^项目看板/ }).click();
  // 再走拼音首字母搜索（nwmj → 内网门禁），有搜索词时文件夹下拉应让位
  await groupDialog.getByLabel('搜索书签').fill('nwmj');
  await groupDialog.getByRole('checkbox', { name: /内网门禁/ }).click();
  check(
    '管理弹窗按文件夹浏览并用拼音首字母搜索加入网站',
    (await groupDialog.getByRole('button', { name: '移除 内网门禁' }).isVisible()) &&
      (await groupDialog.getByRole('button', { name: '移除 项目看板' }).isVisible()) &&
      (await folderSelect.isDisabled()),
  );
  await groupDialog.getByRole('button', { name: '保存' }).click();

  const devRegion = () => page.getByRole('region', { name: '开发', exact: true });
  await devRegion().getByRole('button', { name: '打开 项目看板' }).waitFor();
  check('保存后首页出现分组分区与磁贴', await devRegion().getByRole('button', { name: '打开 内网门禁' }).isVisible());
  check('分组数计入概览摘要', (await page.getByRole('group', { name: '首页概览' }).textContent()).includes('1 网站组'));
  // 「快捷」只配了网站组、没选文件夹：页签条用星标角标给出分组数，不再显示「0」。
  // 页签的可访问名称带着角标文字（如「快捷 1 个常用网站组」），所以下面都用前缀匹配定位页签
  const quickTab = page.getByRole('tab', { name: /^快捷/ });
  check(
    '只配网站组的页签显示星标分组数，页签条与概览条都不再显示 0',
    (await quickTab.getByLabel('1 个常用网站组').textContent())?.trim() === '1' &&
      (await quickTab.textContent())?.includes('0') === false &&
      (await page.getByRole('group', { name: '首页概览' }).textContent())?.includes('0 文件夹') === false,
  );

  // 磁贴和书签卡片一样必须开新标签页：原地打开会替换掉用户正在看的首页
  const tileOpened = context.waitForEvent('page');
  await devRegion().getByRole('button', { name: '打开 项目看板' }).click();
  const tileTarget = await tileOpened;
  await tileTarget.waitForLoadState('domcontentloaded');
  check('磁贴在新标签页打开且首页未被替换', tileTarget.url().startsWith(base) && page.url() === hub);
  await tileTarget.close();

  const tileOrder = () =>
    devRegion()
      .locator('.site-tile[aria-label^="打开"]')
      .evaluateAll((nodes) => nodes.map((node) => node.getAttribute('aria-label')));
  const orderBefore = await tileOrder();
  await devRegion().getByRole('button', { name: '打开 项目看板' }).dragTo(devRegion().getByRole('button', { name: '打开 内网门禁' }));
  // 拖拽后的写盘是异步的：等首块磁贴换成被拖的那块再取顺序
  await page
    .waitForFunction(() => document.querySelector('.site-tile[aria-label^="打开"]')?.getAttribute('aria-label') === '打开 内网门禁', null, {
      timeout: 5000,
    })
    .catch(() => {});
  const orderDragged = await tileOrder();
  check('拖拽磁贴调整组内顺序', orderDragged.length === 2 && orderDragged[0] !== orderBefore[0], JSON.stringify({ orderBefore, orderDragged }));

  await page.reload();
  await devRegion().getByRole('button', { name: '打开 项目看板' }).waitFor();
  check('刷新后分组、磁贴与拖拽后的顺序都保留', JSON.stringify(await tileOrder()) === JSON.stringify(orderDragged));

  // 落点指示条：原生拖拽进行中读目标磁贴的 data-drop-side，再把鼠标拖回自身松手（不改动数据）
  const tileCenter = async (label) => {
    const box = await devRegion().getByRole('button', { name: label }).boundingBox();
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  };
  const [head, next] = [await tileCenter(orderDragged[0]), await tileCenter(orderDragged[1])];
  await page.mouse.move(head.x, head.y);
  await page.mouse.down();
  await page.mouse.move(next.x, next.y, { steps: 6 });
  const sideOnTarget = await devRegion().getByRole('button', { name: orderDragged[1] }).getAttribute('data-drop-side');
  await page.mouse.move(head.x, head.y, { steps: 6 });
  const sideOnSelf = await devRegion().getByRole('button', { name: orderDragged[0] }).getAttribute('data-drop-side');
  await page.mouse.up();
  check(
    '拖拽进行时目标磁贴按方向显示落点指示条，拖回自身不显示',
    sideOnTarget === 'after' && sideOnSelf === null,
    JSON.stringify({ sideOnTarget, sideOnSelf }),
  );
  check('指示条试拖后数据未被改动', JSON.stringify(await tileOrder()) === JSON.stringify(orderDragged));

  // 首页卡片星标：当前页签没有分组时可就地新建
  await page.getByRole('tab', { name: /^常用/ }).click();
  await page.getByRole('heading', { name: '学习', exact: true }).waitFor();
  const courseCard = page.locator('.bookmark-card', { hasText: '课程主页' }).first();
  await courseCard.hover();
  await courseCard.getByRole('button', { name: '加入常用组 课程主页' }).click();
  const addDialog = page.getByRole('dialog', { name: '加入常用组' });
  await addDialog.waitFor();
  check('卡片星标打开「加入常用组」弹窗', await addDialog.getByText(/「课程主页」加入常用组后/).isVisible());
  await addDialog.getByLabel('新分组名称').fill('学习常用');
  await addDialog.getByRole('button', { name: '创建并加入' }).click();
  await page.getByRole('heading', { name: '学习常用', exact: true }).waitFor();
  check(
    '星标入口就地新建分组并加入',
    await page.getByRole('region', { name: '学习常用', exact: true }).getByRole('button', { name: '打开 课程主页' }).isVisible(),
  );
  // 加入后卡片上的星标实心（aria-pressed），没加入的保持空心；页签条同步出现星标角标
  await page.locator('.bookmark-card button[aria-label="加入常用组 课程主页"][aria-pressed="true"]').first().waitFor();
  check(
    '加入后卡片星标变为已加入，未加入的保持空心',
    (await page.locator('.bookmark-card button[aria-label="加入常用组 课程主页"]').first().getAttribute('aria-pressed')) ===
      'true' &&
      (await page.locator('.bookmark-card button[aria-label="加入常用组 慢速站点"]').first().getAttribute('aria-pressed')) ===
        'false',
  );
  check(
    '页签条同步出现常用网站组角标',
    (await page.getByRole('tab', { name: /^常用/ }).getByLabel('1 个常用网站组').textContent())?.trim() === '1',
  );

  // 入口意图决定光标落点：「添加网站」直接进搜索框，「编辑分组」进分组名称
  const studyRegion = page.getByRole('region', { name: '学习常用', exact: true });
  await studyRegion.getByRole('button', { name: '添加网站' }).click();
  await groupDialog.waitFor();
  check(
    '「添加网站」打开管理弹窗并直接聚焦搜索框',
    await groupDialog.getByLabel('搜索书签').evaluate((node) => node === document.activeElement),
  );
  await groupDialog.getByRole('button', { name: '取消' }).click();
  await studyRegion.getByRole('button', { name: '编辑分组 学习常用' }).click();
  await groupDialog.waitFor();
  check(
    '「编辑分组」打开管理弹窗并聚焦分组名称',
    await groupDialog.getByLabel('分组名称', { exact: true }).evaluate((node) => node === document.activeElement),
  );
  await groupDialog.getByRole('button', { name: '取消' }).click();
  check(
    '网站组分区排在文件夹分区之上',
    await page.evaluate(() => {
      const tile = document.querySelector('.site-tile[aria-label="打开 课程主页"]');
      const card = document.querySelector('.bookmark-card');
      return Boolean(tile && card) && tile.getBoundingClientRect().bottom <= card.getBoundingClientRect().top;
    }),
  );

  // 管理台批量加入：列出全部页签的分组，加入后清空选择
  await page.goto(`${options}#bookmarks`);
  await page.getByRole('button', { name: '新建书签' }).first().waitFor();
  await page.locator('input[aria-label="选择 课程主页"]').first().check();
  await page.locator('input[aria-label="选择 在线工具"]').first().check();
  await page.getByRole('button', { name: '加入常用组…' }).click();
  await page.getByRole('dialog', { name: '加入常用组' }).getByRole('button', { name: /^快捷 › 开发，/ }).click();
  await page.getByText('已将 2 条书签加入「开发」').waitFor();
  check('管理台批量加入常用组并清空选择', !(await page.getByText(/已选 \d+ 项/).isVisible().catch(() => false)));
  // 管理台里已在常用组的书签，行星标同样显示为已加入
  check(
    '管理台行上的星标随加入变为已加入',
    (await page.locator('button[aria-label="加入常用组 课程主页"]').first().getAttribute('aria-pressed')) === 'true' &&
      (await page.locator('button[aria-label="加入常用组 慢速站点"]').first().getAttribute('aria-pressed')) === 'false',
  );

  await page.goto(hub);
  await page.getByRole('tab', { name: /^快捷/ }).click();
  await devRegion().getByRole('button', { name: '打开 在线工具' }).waitFor();
  check('批量加入的网站出现在首页分组', (await tileOrder()).length === 4);
  await noOverflow(page, '网站组页签 1280');
  await shot(page, 'newtab-site-groups');
  // 回到默认页签：后续断言沿用「常用」页签的形态
  await page.getByRole('tab', { name: /^常用/ }).click();
  await page.getByRole('heading', { name: '工作', exact: true }).waitFor();

  await page.getByRole('button', { name: '新建页签' }).click();
  await page.getByRole('dialog', { name: '新建页签' }).getByLabel('页签名称').fill('娱乐');
  await page.getByRole('button', { name: '创建并选择文件夹' }).click();
  await page.getByRole('dialog', { name: /选择文件夹/ }).getByRole('button', { name: '取消' }).click();
  check('新页签创建并激活', await page.getByRole('tab', { name: /娱乐/ }).getAttribute('aria-selected') === 'true');
  check('空页签显示引导', await page.getByRole('heading', { name: '这个页签还没有选择文件夹' }).isVisible());
  await page.getByRole('tab', { name: /^常用/ }).click();
  await page.getByRole('heading', { name: '工作', exact: true }).waitFor();

  await page.getByRole('button', { name: '视图设置' }).click();
  await page.getByLabel('背景样式').waitFor();
  check('齿轮展开视图栏，控件全部可达', await page.getByRole('button', { name: '重置视图' }).isVisible());
  await page.getByRole('button', { name: '列表', exact: true }).click();
  check('列表布局生效', await page.locator('.bookmark-card').first().evaluate((node) => getComputedStyle(node).flexDirection) === 'row');
  await page.getByRole('button', { name: '网格', exact: true }).click();
  const viewBarPersisted = await page.evaluate(
    async () => (await chrome.storage.local.get('sbh:settings'))['sbh:settings']?.dashboard?.viewBarOpen,
  );
  check('视图栏展开状态写盘', viewBarPersisted === true, `viewBarOpen=${viewBarPersisted}`);
  await page.getByRole('button', { name: '视图设置' }).click();
  check('视图栏可再次收起', (await page.locator('#sbh-view-bar').count()) === 0);
  await page.getByRole('button', { name: /当前主题/ }).click();
  check('浅色主题生效', await page.evaluate(() => document.documentElement.classList.contains('light')));
  await shot(page, 'newtab-light');
  await page.getByRole('button', { name: /当前主题/ }).click();
  await page.getByRole('button', { name: /当前主题/ }).click();

  // ---------- 搜索 ----------
  process.stdout.write('\n[4] 书签优先搜索与键盘\n');
  const searchInput = page.getByRole('combobox', { name: '全局搜索' });
  await searchInput.click();
  await searchInput.fill('项目');
  await page.getByRole('listbox', { name: '搜索结果' }).waitFor();
  const firstResult = page.getByRole('option').first();
  check('搜索命中书签', (await firstResult.textContent()).includes('项目看板'));
  await searchInput.press('ArrowDown');
  await searchInput.press('ArrowDown');
  const activeText = await page.locator('.result-row[data-active="true"]').textContent();
  check('方向键切换选中项', Boolean(activeText));
  const activeDesc = await searchInput.getAttribute('aria-activedescendant');
  const activeOptionId = await page.locator('.result-row[data-active="true"]').getAttribute('id');
  check(
    'aria-activedescendant 指向当前选中项',
    Boolean(activeDesc) && activeDesc === activeOptionId,
    `desc=${activeDesc} option=${activeOptionId}`,
  );
  await searchInput.press('Escape');
  check('Esc 关闭结果面板', !(await page.getByRole('listbox', { name: '搜索结果' }).isVisible().catch(() => false)));
  check('面板关闭后移除 aria-activedescendant', (await searchInput.getAttribute('aria-activedescendant')) === null);

  await searchInput.fill('xiangmu');
  await page.getByRole('listbox', { name: '搜索结果' }).waitFor();
  check('全拼匹配命中', (await page.getByRole('option').first().textContent()).includes('项目看板'));

  await searchInput.fill('kanban');
  await page.getByRole('listbox', { name: '搜索结果' }).waitFor();
  check('拼音首字母匹配命中', (await page.getByRole('option').first().textContent()).includes('项目看板'));

  await searchInput.fill('不存在的关键词zzz');
  await page.getByRole('listbox', { name: '搜索结果' }).waitFor();
  const resultTexts = await page.getByRole('option').allTextContents();
  check('无书签时兜底网页搜索', resultTexts.some((text) => text.includes('默认搜索引擎')));
  await shot(page, 'newtab-search');

  await searchInput.fill('项目');
  await page.getByRole('listbox', { name: '搜索结果' }).waitFor();
  const opened = context.waitForEvent('page');
  await searchInput.press('Enter');
  const openedPage = await opened;
  await openedPage.waitForLoadState('domcontentloaded');
  check('Enter 一律新标签页打开书签', openedPage.url().startsWith(base));
  check('原页签未被原地替换', page.url() === hub);
  await openedPage.close();
  await searchInput.press('Escape');

  // ---------- 管理台 CRUD ----------
  process.stdout.write('\n[5] 管理台增删改与撤销\n');
  await page.goto(`${options}#bookmarks`);
  await page.getByRole('button', { name: '新建书签' }).first().click();
  const drawer = page.getByRole('dialog', { name: '新建书签' });
  await drawer.getByLabel('书签标题').fill('端到端新增');
  await drawer.getByLabel('书签网址').fill(`${base}/ok`);
  await drawer.getByRole('button', { name: '添加书签' }).click();
  await page.getByText('已添加书签').waitFor();
  check('新建书签落库', await page.getByRole('button', { name: '端到端新增', exact: false }).first().isVisible());
  const focusBack = await page.evaluate(() => ({
    tag: document.activeElement?.tagName ?? '',
    text: document.activeElement?.textContent?.trim() ?? '',
  }));
  check(
    '抽屉关闭后焦点归还触发按钮',
    focusBack.tag === 'BUTTON' && focusBack.text.includes('新建书签'),
    JSON.stringify(focusBack),
  );

  await page.getByRole('button', { name: '编辑 端到端新增' }).click();
  const editDrawer = page.getByRole('dialog', { name: '端到端新增' });
  let tabInside = true;
  for (let i = 0; i < 30; i += 1) {
    await page.keyboard.press('Tab');
    if (!(await editDrawer.evaluate((node) => node.contains(document.activeElement)))) {
      tabInside = false;
      break;
    }
  }
  check('抽屉内连按 Tab 不越界到背景', tabInside);
  await editDrawer.getByLabel('书签标题').fill('端到端改名');
  await editDrawer.getByLabel('添加标签', { exact: true }).fill('e2e');
  await editDrawer.getByLabel('添加标签', { exact: true }).press('Enter');
  await editDrawer.getByRole('button', { name: '保存修改' }).click();
  await page.getByText('已保存修改').waitFor();
  check('重命名生效', await page.getByRole('button', { name: '编辑 端到端改名' }).isVisible());

  await page.getByRole('button', { name: '删除 端到端改名' }).click();
  await page.getByRole('dialog', { name: '删除 1 项' }).getByRole('button', { name: '确认删除' }).click();
  await page.getByRole('button', { name: '撤销' }).waitFor();
  check('删除后出现撤销', true);
  check('删除后行消失', !(await page.getByRole('button', { name: '编辑 端到端改名' }).isVisible().catch(() => false)));
  await page.getByRole('button', { name: '撤销' }).click();
  await page.getByText(/已恢复 1 项/).waitFor();
  check('撤销恢复书签', await page.getByRole('button', { name: '编辑 端到端改名' }).isVisible());
  await shot(page, 'options-bookmarks');
  await noOverflow(page, '管理台 1280');

  // ---------- 批量作用域（v3 S7） ----------
  process.stdout.write('\n[5.5] 批量选择作用域\n');
  const rowCount = await page.locator('input[aria-label^="选择 "]').count();
  await page.getByRole('button', { name: /全选/ }).click();
  const banner = page.getByText(/已选 \d+ 项/);
  await banner.waitFor();
  const bannerCount = Number((await banner.textContent()).match(/\d+/)[0]);
  check('全选后横幅计数等于可见行数', bannerCount === rowCount && rowCount > 1, `banner=${bannerCount} rows=${rowCount}`);

  await page.getByRole('button', { name: '删除', exact: true }).click();
  // 独立读对话框自身的 aria-label 计数再比对，而不是用横幅计数预置定位器（否则断言恒真）
  const bulkDialog = page.getByRole('dialog');
  await bulkDialog.waitFor();
  const dialogCount = Number(
    ((await bulkDialog.getAttribute('aria-label')) ?? '').match(/\d+/)?.[0] ?? NaN,
  );
  check('批量删除作用域与横幅计数一致', dialogCount === bannerCount, `dialog=${dialogCount} banner=${bannerCount}`);
  await bulkDialog.getByRole('button', { name: '取消' }).click();

  await page.getByLabel('筛选书签').fill('项目看板');
  await page.waitForTimeout(250);
  check('改筛选后选择集归零', !(await banner.isVisible().catch(() => false)));
  await page.getByLabel('筛选书签').fill('');
  await page.waitForTimeout(250);

  // ---------- 智能清理 ----------
  process.stdout.write('\n[6] 智能清理真实 HTTP 检测\n');
  await page.goto(`${options}#cleaner`);
  await page.getByRole('slider', { name: '单条超时' }).fill('2000');
  await page.getByRole('slider', { name: '同域名间隔' }).fill('0');
  await page.getByRole('slider', { name: '并发请求数' }).fill('3');
  // 滑杆为防抖提交（v2 R6e）：等 300ms 防抖 + 落盘后再开跑
  await page.waitForTimeout(500);
  await page.getByRole('button', { name: '开始全面检测' }).first().click();
  await page.getByText(/检测完成：/).waitFor({ timeout: 60000 });
  await page.getByRole('tab', { name: /失效链接/ }).click();
  check('检出 404 失效链接', await page.getByText('已下线文档').first().isVisible());
  await page.getByRole('tab', { name: /访问受限/ }).click();
  check('检出 403 受限链接', await page.getByText('内网门禁').first().isVisible());
  await page.getByRole('tab', { name: /检测异常/ }).click();
  check('检出超时链接', await page.getByText('慢速站点').first().isVisible());
  await page.getByRole('tab', { name: /重复书签/ }).click();
  check('检出重复分组', await page.getByText('同一网址').first().isVisible());
  await page.getByRole('tab', { name: /空文件夹/ }).click();
  check('检出嵌套空文件夹', await page.getByText(/空目录/).first().isVisible());
  await shot(page, 'options-cleaner');

  await page.getByRole('tab', { name: /失效链接/ }).click();
  await page.getByRole('button', { name: /清理全部 1 条/ }).click();
  await page.getByRole('dialog', { name: '删除 1 项' }).getByRole('button', { name: '确认删除' }).click();
  await page.getByText('已删除 1 项，可在回收站恢复').waitFor();
  check('清理失效链接成功', true);

  await page.goto(`${options}#backup`);
  const purgeLabel = await page.locator('button[aria-label^="永久删除批次："]').first().getAttribute('aria-label');
  const batchRowText = (await page.locator('article').first().textContent()) ?? '';
  const batchName = (purgeLabel ?? '').replace(/^永久删除批次：/, '').replace(/（\d+ 项）$/, '');
  check('永久删除按钮名可定位到具体批次', batchName.length > 0 && batchRowText.includes(batchName), `label=${purgeLabel}`);
  await page.getByRole('button', { name: /^恢复批次/ }).first().click();
  await page.getByText(/已恢复 1 项/).waitFor();
  check('回收站恢复成功', true);

  // ---------- 清缓存范围与状态同步（v3 S9） ----------
  process.stdout.write('\n[6.5] 清缓存范围与状态同步\n');
  // 全程走侧边栏导航（同文档切换），确保 useHealth 的内存状态不被整页重载掩盖
  await page.getByRole('button', { name: '书签管理', exact: true }).click();
  await page.getByLabel('链接状态筛选').selectOption('issue');
  await page.waitForTimeout(300);
  const issueBefore = await page.locator('input[aria-label^="选择 "]').count();
  check('清缓存前「有问题」筛选命中行', issueBefore > 0, `rows=${issueBefore}`);

  await page.getByRole('button', { name: '设置', exact: true }).click();
  await page.getByRole('button', { name: /清除检测缓存/ }).click();
  const cacheDialog = page.getByRole('dialog', { name: '清除检测缓存' });
  await cacheDialog.waitFor();
  const cacheDesc = (await cacheDialog.textContent()) ?? '';
  check('清缓存文案说明历史报告一并删除', cacheDesc.includes('报告'), cacheDesc);
  await cacheDialog.getByRole('button', { name: '清除缓存' }).click();
  await page.getByText('检测缓存已清除').waitFor();

  await page.getByRole('button', { name: '书签管理', exact: true }).click();
  await page.getByLabel('链接状态筛选').selectOption('issue');
  await page.waitForTimeout(300);
  const issueAfter = await page.locator('input[aria-label^="选择 "]').count();
  check('清缓存后健康状态同步归零', issueAfter === 0, `before=${issueBefore} after=${issueAfter}`);

  await page.getByRole('button', { name: '智能清理', exact: true }).click();
  check('历史报告随缓存一并清空', await page.getByLabel('清空历史报告').isDisabled());

  // ---------- 弹窗 ----------
  process.stdout.write('\n[7] 弹窗 360x560\n');
  const popupPage = await context.newPage();
  await popupPage.setViewportSize({ width: 360, height: 560 });
  await popupPage.goto(popup);
  await popupPage.getByRole('combobox', { name: '全局搜索' }).waitFor();

  // 管理台必须开新标签页：复用已有标签会把用户正在用的面板刷新掉
  const optionsOpened = context.waitForEvent('page');
  await popupPage.getByRole('button', { name: /管理台/ }).click();
  const optionsTab = await optionsOpened;
  await optionsTab.waitForLoadState('domcontentloaded');
  check('管理台在新标签页打开', optionsTab.url().includes('options.html'));
  await optionsTab.close();
  await popupPage.bringToFront();

  await popupPage.getByRole('combobox', { name: '全局搜索' }).fill('项目');
  await popupPage.getByRole('listbox', { name: '搜索结果' }).waitFor();
  const firstOption = popupPage.getByRole('option').first();
  check('弹窗搜索命中', (await firstOption.textContent()).includes('项目看板'));
  // textContent 读得到 ≠ 用户点得到：补可见性与中心点命中测试
  check(
    '弹窗首条结果可见且可命中',
    (await firstOption.isVisible()) &&
      (await firstOption.evaluate((node) => {
        const box = node.getBoundingClientRect();
        const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
        return box.height > 0 && (node === hit || node.contains(hit));
      })),
  );
  await noOverflow(popupPage, '弹窗 360');

  // 纵向可达性：被裁切的元素 textContent 照样读得到，必须用命中测试断言。
  // 注意：Playwright 无法打开真正的工具栏弹窗，用新标签页打开 popup.html 会命中
  // isTabContext() → tab 形态，弹窗形态的 CSS 根本不会生效。这里显式落回 popup
  // 形态并把视口压到 360x600，等价复现工具栏弹窗的高度约束。
  await popupPage.setViewportSize({ width: 360, height: 600 });
  await popupPage.evaluate(() => {
    document.documentElement.dataset.sbhLayout = 'popup';
  });
  await popupPage.getByRole('combobox', { name: '全局搜索' }).fill('127.0.0.1');
  await popupPage.getByRole('listbox', { name: '搜索结果' }).waitFor();
  const popupReach = await popupPage.evaluate(() => {
    const body = document.body;
    const panel = document.getElementById('sbh-results');
    const options = panel ? [...panel.querySelectorAll('[role="option"]')] : [];
    const last = options[options.length - 1];
    // footer 用语义标签定位：位置索引会随 App 结构漂移，缺失时还恒真
    const footer = document.querySelector('footer');
    const hitInside = (node) => {
      if (!node) return false;
      const box = node.getBoundingClientRect();
      const el = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
      return !!node.contains(el) || node === el;
    };
    return {
      layout: document.documentElement.dataset.sbhLayout,
      optionCount: options.length,
      lastOptionReachable: hitInside(last),
      footerFound: !!footer,
      footerBottom: footer ? Math.round(footer.getBoundingClientRect().bottom) : -1,
      bodyBottom: Math.round(body.getBoundingClientRect().bottom),
      bodyClipped: body.scrollHeight > body.clientHeight + 1,
    };
  });
  check('弹窗末条搜索结果可点击（未被裁切）', popupReach.lastOptionReachable, JSON.stringify(popupReach));
  check(
    '弹窗页脚存在且在窗口内',
    popupReach.footerFound && popupReach.footerBottom <= popupReach.bodyBottom + 1,
    JSON.stringify(popupReach),
  );
  check('弹窗内容不靠 body 裁切隐藏', !popupReach.bodyClipped, JSON.stringify(popupReach));

  await shot(popupPage, 'popup-360');
  await popupPage.close();

  // ---------- 弹窗在标签页形态自适应宽度 ----------
  process.stdout.write('\n[7.5] 弹窗宽屏自适应\n');
  const widePopup = await context.newPage();
  await widePopup.setViewportSize({ width: 1280, height: 800 });
  await widePopup.goto(popup);
  await widePopup.getByRole('combobox', { name: '全局搜索' }).waitFor();
  const wideMetrics = await widePopup.evaluate(() => {
    const root = document.getElementById('root');
    const column = document.querySelector('#root .max-w-\\[900px\\]');
    const rect = column?.getBoundingClientRect();
    return {
      layout: document.documentElement.dataset.sbhLayout,
      rootWidth: root ? Math.round(root.getBoundingClientRect().width) : 0,
      viewport: window.innerWidth,
      columnWidth: rect ? Math.round(rect.width) : 0,
      columnLeft: rect ? Math.round(rect.left) : 0,
    };
  });
  check('弹窗识别为标签页形态', wideMetrics.layout === 'tab', JSON.stringify(wideMetrics));
  check('弹窗铺满标签页宽度，无留白', wideMetrics.rootWidth >= wideMetrics.viewport - 2, JSON.stringify(wideMetrics));
  check(
    '弹窗内容列收敛并居中',
    wideMetrics.columnWidth <= 902 && Math.abs(wideMetrics.columnLeft - (wideMetrics.viewport - wideMetrics.columnWidth) / 2) <= 2,
    JSON.stringify(wideMetrics),
  );
  await noOverflow(widePopup, '弹窗 1280');
  await shot(widePopup, 'popup-1280');
  await widePopup.close();

  // ---------- 宽屏 ----------
  process.stdout.write('\n[8] 1920x1080 布局\n');
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto(hub);
  await page.getByRole('heading', { name: '工作', exact: true }).waitFor();
  await noOverflow(page, '首页 1920');
  await shot(page, 'newtab-1920');
  await page.goto(`${options}#bookmarks`);
  await page.getByRole('button', { name: '新建书签' }).first().waitFor();
  await noOverflow(page, '管理台 1920');
  await shot(page, 'options-1920');

  // ---------- 控制台 ----------
  process.stdout.write('\n[9] 控制台错误\n');
  // 清理页会对失效/受限链接发起 favicon 查询，_favicon 端点 404/403 属预期网络噪音
  const realErrors = consoleErrors.filter(
    (line) => !/favicon|Failed to load resource|ERR_BLOCKED_BY_CLIENT|net::ERR_ABORTED/.test(line),
  );
  check('无运行时控制台错误', realErrors.length === 0, realErrors.slice(0, 6).join(' | '));
} catch (error) {
  failures.push(`脚本异常: ${error.message}`);
  process.stdout.write(`\n脚本异常: ${error.stack}\n`);
} finally {
  await context.close();
  server.close();
  await rm(profile, { recursive: true, force: true }).catch(() => {});
}

process.stdout.write(`\n通过 ${passed} 项，失败 ${failures.length} 项\n`);
if (failures.length) {
  process.stdout.write(failures.map((item) => ` - ${item}`).join('\n') + '\n');
  process.exit(1);
}
