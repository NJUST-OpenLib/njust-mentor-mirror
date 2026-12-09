// 导师信息镜像的抓取段。
//
// 目标站点 gsmis.njust.edu.cn 整站在瑞数动态防护后面：纯请求一律 412，正文是
// 一段 23 KB 左右的挑战页，里面带一个服务端下发的 HttpOnly Cookie（后文叫 O）
// 和一段外链 VM 主体，页面末尾再调一个随机命名的函数触发计算，算出第二个
// Cookie（后文叫 T）。
//
// 这里不用浏览器，也不用无头浏览器：把挑战页和 VM 主体取回来，在 sdenv 提供的
// 补环境窗口里按文档顺序执行，T 就出来了，之后全程纯 HTTP。做法同「瑞数 6 代
// 纯 Node 补环境」那一类公开实践。
//
// 实测数据：
//   挑战页 412，正文约 23 KB，O 的有效期约 10 年
//   VM 主体 200，138,906 字节，每次挑战文件名都不同
//   T 长度 237，生成耗时约 0.5 至 0.9 秒（含取两页）
//   一个 T 连续请求 12 份档案全部 200，每份约 0.5 秒
//   T 到第 120 秒起全部 412，这里按 45 秒主动续期
//
// 用法：
//   node fetch.js
//   node fetch.js --yxsh 101,102
//   node fetch.js --max-profiles 20
//   node fetch.js --out /tmp/mentor
// 默认输出到当前目录下的 raw/（原始页面、照片、流水账）。
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const https = require('https');

const DIRECTORY_URL = 'https://gs.njust.edu.cn/dsjs/list.htm';
const BASE = 'https://gsmis.njust.edu.cn/open/';
const ROSTER_URL = (yxsh) => `${BASE}DsDir_View.aspx?yxsh=${yxsh}`;
// 与补环境窗口里的 navigator.userAgent 保持一致，两边不一致时服务端仍放行，
// 但没有理由留这个差异。
const UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const TOKEN_NAME = 'FSSBBIl1UgzbN7NT';
// 校内站点同时有 A 与 AAAA 记录，但机房到 IPv6 没有路由。Node 默认会同时
// 尝试两种地址族，且每次尝试只等 250 毫秒，实测在 GitHub runner 上会先
// 撞上 ENETUNREACH 再对 IPv4 报 ETIMEDOUT（curl 同一时刻 0.35 秒就通）。
// 固定 IPv4、关掉自动选择，行为才与 curl 一致。
const CONNECT_OPTIONS = { family: 4, autoSelectFamily: false };
// 挑战页 Set-Cookie 下发的那个，与 T 配对使用，有效期约 10 年。
const SERVER_COOKIE_NAME = 'FSSBBIl1UgzbN7NS';
// 实测 60 秒内可用，留一半余量，避免正好卡在失效瞬间。
const TOKEN_TTL_MS = 45000;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const digest = (text) => crypto.createHash('sha1').update(text).digest('hex');

// sdenv 的 document.all 用的是 C++ 插件，编译它需要 Visual Studio。插件只提供
// 「取属性不报错、length 固定」的替身，纯 JS 能顶替，所以缺 .node 时补一个 .js。
// 名称相同的 .node 优先于 .js，已有编译产物时不会覆盖。
function ensureDocumentAllShim() {
  const target = path.join(
    __dirname,
    'node_modules',
    'sdenv',
    'build',
    'Release',
  );
  const binary = path.join(target, 'documentAll.node');
  const shim = path.join(target, 'documentAll.js');
  if (fs.existsSync(binary) || fs.existsSync(shim)) return;
  fs.mkdirSync(target, { recursive: true });
  fs.writeFileSync(
    shim,
    `function getDocumentAll(options) {
  const length = (options && options.length) || 0;
  const collection = {
    length,
    item() { return null; },
    namedItem() { return null; },
  };
  return new Proxy(collection, {
    get(target, prop) {
      if (prop === Symbol.toPrimitive) return () => '';
      if (prop === 'toString') return () => '[object HTMLAllCollection]';
      if (prop in target) return target[prop];
      return undefined;
    },
    has(target, prop) { return prop in target; },
  });
}
module.exports = { getDocumentAll };
`,
    'utf8',
  );
}
ensureDocumentAllShim();

// sdenv 只在真正抓取时需要。延迟到用的时候再 require，这样 --browse-only
// 重建目录页不必先装依赖。
function loadSdenv() {
  return require('sdenv');
}

function parseArgs(argv) {
  const args = {
    out: '.',
    yxsh: null,
    maxProfiles: 0,
    delay: 150,
    rosterOnly: false,
    browseOnly: false,
    imagesOnly: false,
  };
  for (let i = 2; i < argv.length; i += 1) {
    const key = argv[i];
    if (key === '--roster-only') {
      args.rosterOnly = true;
      continue;
    }
    if (key === '--browse-only') {
      args.browseOnly = true;
      continue;
    }
    if (key === '--images-only') {
      args.imagesOnly = true;
      continue;
    }
    const value = argv[i + 1];
    i += 1;
    if (key === '--out') args.out = value;
    else if (key === '--yxsh') args.yxsh = value.split(',').map((s) => s.trim()).filter(Boolean);
    else if (key === '--max-profiles') args.maxProfiles = Number(value) || 0;
    else if (key === '--delay') args.delay = Number(value) || 0;
    else throw new Error(`未知参数 ${key}`);
  }
  return args;
}

function request(url, { cookie = '', binary = false, referer = '' } = {}) {
  return new Promise((resolve, reject) => {
    const headers = {
      'User-Agent': UA,
      'Accept-Language': 'zh-CN,zh;q=0.9',
      Accept: binary
        ? 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8'
        : 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    };
    if (referer) headers.Referer = referer;
    if (cookie) headers.Cookie = cookie;
    // 页面里的图片有一部分是 http 地址，按协议选模块，不能固定用 https。
    const proto = new URL(url).protocol === 'http:' ? require('http') : https;
    proto
      .get(url, { headers, ...CONNECT_OPTIONS }, (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const buffer = Buffer.concat(chunks);
          resolve({
            status: res.statusCode,
            headers: res.headers,
            buffer,
            text: binary ? '' : buffer.toString('utf8'),
          });
        });
      })
      .on('error', reject);
  });
}

// ---- 会话：服务端 Cookie 与算出来的 T ----
const session = { server: '', token: '', at: 0 };

function cookieHeader() {
  return [session.server, session.token].filter(Boolean).join('; ');
}

// 取一次挑战页，跑一遍 VM，拿到 T。
async function refreshSession() {
  const started = Date.now();
  const challenge = await request(ROSTER_URL('101'), { referer: BASE });
  if (challenge.status !== 412) {
    throw new Error(`挑战页状态异常：${challenge.status}`);
  }
  session.server = ((challenge.headers['set-cookie'] || []).join('; ') || '').split(';')[0];
  if (!session.server.startsWith(SERVER_COOKIE_NAME)) {
    throw new Error('挑战页没有下发服务端 Cookie，防护可能改版');
  }

  const scriptSrc = (challenge.text.match(/src="([^"]*\.js)"/) || [])[1];
  if (!scriptSrc) throw new Error('挑战页里没有 VM 主体地址');
  const vmUrl = new URL(scriptSrc, BASE).toString();
  const vm = await request(vmUrl, { cookie: session.server, referer: ROSTER_URL('101') });
  if (vm.status !== 200 || vm.text.length < 1000) {
    throw new Error(`VM 主体取不到：${vm.status}，${vm.text.length} 字符`);
  }

  // 外链改内联，省掉一次带 Cookie 的请求，也让执行顺序与浏览器一致。
  const html = challenge.text.replace(
    /<script[^>]*src="[^"]*\.js"[^>]*>\s*<\/script>/i,
    () => `<script type="text/javascript" charset="utf-8">${vm.text}</script>`,
  );
  const pageUrl = ROSTER_URL('101');
  const { jsdomFromText } = loadSdenv();
  const dom = jsdomFromText(html, {
    url: pageUrl,
    referrer: 'https://gsmis.njust.edu.cn/',
    contentType: 'text/html',
    runScripts: 'dangerously',
  });

  let token = '';
  // VM 会在几轮定时器里反复刷新 T，拿到第一个可用的就走。
  for (let i = 0; i < 20; i += 1) {
    await sleep(300);
    const jar = dom.cookieJar.getCookieStringSync(pageUrl);
    const match = jar.match(new RegExp(`${TOKEN_NAME}=[^;]+`));
    if (match) {
      token = match[0];
      break;
    }
  }
  try {
    dom.window.close();
  } catch (_) {
    // 关闭失败不影响结果。
  }

  if (!token) throw new Error('VM 没有生成 Cookie');
  session.token = token;
  session.at = Date.now();
  console.log(
    `  续期：T 长度 ${token.split('=')[1].length}，用时 ${((Date.now() - started) / 1000).toFixed(1)}s`,
  );
}

// 带会话取一页。遇到 412 说明 T 过期，原地续期后重试一次。
async function fetchPage(url, note = '') {
  if (Date.now() - session.at > TOKEN_TTL_MS) await refreshSession();
  let res = await request(url, { cookie: cookieHeader(), referer: ROSTER_URL('101') });
  if (res.status === 412) {
    await refreshSession();
    res = await request(url, { cookie: cookieHeader(), referer: ROSTER_URL('101') });
  }
  if (res.status !== 200) {
    throw new Error(`${note || url} 请求失败：${res.status}`);
  }
  return res;
}

// ---- 抓取 ----

// 学院目录在普通站点上，没有防护，直接 HTTP。
async function loadDirectory(outDir) {
  const res = await request(DIRECTORY_URL);
  if (res.status !== 200) throw new Error(`学院目录请求失败：${res.status}`);
  fs.mkdirSync(path.join(outDir, 'raw'), { recursive: true });
  fs.writeFileSync(path.join(outDir, 'raw', 'directory.html'), res.text, 'utf8');

  const entries = parseDirectoryHtml(res.text);
  if (entries.length === 0) throw new Error('学院目录里没有解析到学院链接');
  console.log(`学院目录：${entries.length} 个学院`);
  return entries;
}

// 从学院目录页里取学院编号与名称。
function parseDirectoryHtml(html) {
  const entries = [];
  const pattern =
    /href="https?:\/\/gsmis\.njust\.edu\.cn\/open\/DsDir_View\.aspx\?yxsh=(\d+)"[^>]*>([\s\S]*?)<\/a>/g;
  let match;
  while ((match = pattern.exec(html)) !== null) {
    const name = match[2].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
    if (!name) continue;
    if (entries.some((e) => e.yxsh === match[1])) continue;
    entries.push({ yxsh: match[1], name });
  }
  return entries;
}

async function fetchRoster(entry, outDir) {
  const started = Date.now();
  const res = await fetchPage(ROSTER_URL(entry.yxsh), `学院 ${entry.name}`);
  const html = res.text;
  fs.writeFileSync(path.join(outDir, 'raw', `roster_${entry.yxsh}.html`), html, 'utf8');

  // 只抽详情链接，不做业务解析。
  const links = new Set();
  const pattern = /TutorInfo\.aspx\?[^"'\\\s>]+/g;
  let match;
  while ((match = pattern.exec(html)) !== null) {
    links.add(`${BASE}${match[0].replace(/&amp;/g, '&')}`);
  }
  const seconds = ((Date.now() - started) / 1000).toFixed(1);
  console.log(`  ${entry.name}：${html.length} 字符，${links.size} 位导师，${seconds}s`);
  return [...links];
}

// 档案页里照片的地址。取不到照片的档案 src 指向 noimage.gif，不算照片。
function photoUrlOf(html) {
  const match = html.match(/<img[^>]*src="([^"]*(?:GetPhotoFile|getphotofile)[^"]*)"[^>]*>/i);
  if (!match) return null;
  if (match[1].toLowerCase().includes('noimage')) return null;
  return new URL(match[1].replace(/&amp;/g, '&'), ROSTER_URL('101')).toString();
}

async function fetchProfile(url, outDir) {
  const res = await fetchPage(url, '档案');
  const html = res.text;
  const key = digest(url);
  fs.writeFileSync(path.join(outDir, 'raw', `profile_${key}.html`), html, 'utf8');
  // 地址也落一份在档案旁边：解析段靠它把档案与照片对上，中断过也不会丢。
  fs.writeFileSync(path.join(outDir, 'raw', `profile_${key}.url`), url, 'utf8');

  let photoBytes = 0;
  const photoUrl = photoUrlOf(html);
  if (photoUrl) {
    try {
      const photo = await request(photoUrl, {
        cookie: cookieHeader(),
        binary: true,
        referer: url,
      });
      if (photo.status === 200 && photo.buffer.length > 0) {
        fs.writeFileSync(path.join(outDir, 'raw', `photo_${key}.jpg`), photo.buffer);
        photoBytes = photo.buffer.length;
      } else {
        console.log(`    照片取不到：${photo.status}，${photo.buffer.length} 字节`);
      }
    } catch (error) {
      console.log(`    照片请求失败：${error.message}`);
    }
  }
  return { key, photoBytes };
}

// ---- 目录页 ----

// 从名单页里取「姓名、档案地址、博导标记」。只做定位，不做业务解析。
//
// 类别靠文档顺序判断：一个学科单元格里先写「博导：」跟一串姓名，再写「硕导：」
// 跟一串姓名，姓名多少不定，所以不能按固定距离回看，只能顺序扫描、记住最近
// 出现的那个标记。
function parseRosterPeople(html) {
  const tokens = [];

  const markPattern = /([硕博])导/g;
  let match;
  while ((match = markPattern.exec(html)) !== null) {
    tokens.push({ at: match.index, doctoral: match[1] === '博' });
  }

  const anchor = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  while ((match = anchor.exec(html)) !== null) {
    if (!match[1].includes('TutorInfo.aspx')) continue;
    const href = /href="([^"]+)"/i.exec(match[1]);
    if (!href) continue;
    tokens.push({ at: match.index, href: href[1], inner: match[2] });
  }

  tokens.sort((a, b) => a.at - b.at);

  const people = [];
  let doctoral = false;
  for (const token of tokens) {
    if (token.href === undefined) {
      doctoral = token.doctoral;
      continue;
    }
    const name = decodeEntities(token.inner.replace(/<[^>]+>/g, ''))
      .replace(/\s+/g, ' ')
      .trim();
    if (!name) continue;
    const url = new URL(token.href.replace(/&amp;/g, '&'), BASE).toString();
    people.push({ name, url, doctoral });
  }
  return people;
}

function decodeEntities(text) {
  return text
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

function escapeHtml(text) {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// 照片文件是否可用。早期抓取会把站点的 noimage.gif 占位图（1635 字节）和
// 请求失败的空响应也存成 .jpg，这类文件不该在目录页里当照片显示。真实照片
// 最小的也有 20 KB 以上，按 4 KB 卡一道即可。格式不按扩展名判断：站点的
// 证件照有 JPEG、PNG、GIF、BMP 等多种，浏览器按内容识别，不影响显示。
function isUsablePhoto(file) {
  try {
    return fs.statSync(file).size >= 4096;
  } catch (_) {
    return false;
  }
}

// 生成 raw/index.html：分学院列出导师，点开是抓下来的原始档案页。
// 只读磁盘上的产物，不联网，所以抓取中断后也能单独生成。
function writeBrowsePage(outDir) {
  const rawDir = path.join(outDir, 'raw');
  const directoryFile = path.join(rawDir, 'directory.html');
  if (!fs.existsSync(directoryFile)) {
    throw new Error('缺少 raw/directory.html，先执行一次抓取');
  }
  const colleges = parseDirectoryHtml(fs.readFileSync(directoryFile, 'utf8'));

  const groups = [];
  let totalPeople = 0;
  let totalPhotos = 0;

  for (const entry of colleges) {
    const rosterFile = path.join(rawDir, `roster_${entry.yxsh}.html`);
    if (!fs.existsSync(rosterFile)) continue;

    const rows = [];
    const seen = new Set();
    for (const person of parseRosterPeople(fs.readFileSync(rosterFile, 'utf8'))) {
      const key = digest(person.url);
      if (seen.has(key)) continue;
      seen.add(key);
      const profile = `profile_${key}.html`;
      if (!fs.existsSync(path.join(rawDir, profile))) continue;
      const photo = `photo_${key}.jpg`;
      const hasPhoto = isUsablePhoto(path.join(rawDir, photo));
      if (hasPhoto) totalPhotos += 1;
      rows.push({ ...person, profile, photo: hasPhoto ? photo : null });
    }
    if (rows.length === 0) continue;

    totalPeople += rows.length;
    groups.push({
      name: entry.name,
      yxsh: entry.yxsh,
      roster: `roster_${entry.yxsh}.html`,
      doctoral: rows.filter((r) => r.doctoral).length,
      rows,
    });
  }

  let generatedAt = '';
  const manifestFile = path.join(rawDir, 'manifest.json');
  if (fs.existsSync(manifestFile)) {
    try {
      const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
      generatedAt = manifest.finishedAt || manifest.startedAt || '';
    } catch (_) {
      // manifest 损坏只影响页面上的时间标注。
    }
  }

  const parts = [];
  parts.push(`<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>导师信息原始页面</title>
<style>
  :root { color-scheme: light dark; }
  * { box-sizing: border-box; }
  body { margin: 0; padding: 28px 20px 60px; background: #f5f5f7; color: #1c1c1e;
    font: 15px/1.65 -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif; }
  header { max-width: 1080px; margin: 0 auto 18px; }
  h1 { margin: 0 0 6px; font-size: 22px; font-weight: 700; }
  .stat { margin: 0 0 16px; font-size: 13px; color: #6b6b70; }
  input { width: 100%; max-width: 360px; padding: 9px 13px; font-size: 14px;
    border: 1px solid #d8d8dc; border-radius: 10px; background: #fff; color: inherit; }
  input:focus { outline: 2px solid #9a8ae6; outline-offset: 1px; }
  .college { max-width: 1080px; margin: 0 auto 10px; background: #fff;
    border-radius: 14px; overflow: hidden; }
  summary { display: flex; align-items: baseline; gap: 10px; padding: 14px 16px;
    cursor: pointer; font-size: 15.5px; font-weight: 600; list-style: none; }
  summary::-webkit-details-marker { display: none; }
  summary::before { content: "＋"; font-size: 13px; color: #9a8ae6; }
  details[open] summary::before { content: "－"; }
  summary em { font-style: normal; font-size: 12px; font-weight: 400; color: #8a8a90; }
  summary a { margin-left: auto; font-size: 12px; font-weight: 400; color: #6b5fd0;
    text-decoration: none; }
  summary a:hover { text-decoration: underline; }
  .people { display: grid; gap: 8px; padding: 0 12px 14px;
    grid-template-columns: repeat(auto-fill, minmax(178px, 1fr)); }
  .person { display: flex; align-items: center; gap: 10px; padding: 7px 10px;
    border-radius: 10px; background: #f7f7f9; color: inherit; text-decoration: none; }
  .person:hover { background: #eeecfa; }
  .person img, .person .blank { width: 34px; height: 42px; border-radius: 7px;
    object-fit: cover; background: #e6e6ea; flex: 0 0 auto; }
  .person .blank { display: flex; align-items: center; justify-content: center;
    font-size: 13px; color: #9a9aa0; }
  .person span { font-size: 14px; }
  .person em { font-style: normal; margin-left: auto; font-size: 11px; color: #8a8a90; }
  .empty { max-width: 1080px; margin: 40px auto; text-align: center; color: #6b6b70; }
  @media (prefers-color-scheme: dark) {
    body { background: #17171a; color: #ececef; }
    .college { background: #1f1f23; }
    input { background: #1f1f23; border-color: #34343a; }
    .person { background: #26262b; }
    .person:hover { background: #2f2d3d; }
    .stat, summary em, .person em, .person .blank { color: #9a9aa2; }
    .person .blank { background: #303036; }
  }
</style>
</head>
<body>
<header>
  <h1>导师信息原始页面</h1>
  <p class="stat">${groups.length} 个学院，${totalPeople} 位导师，${totalPhotos} 张照片${
    generatedAt ? `，抓取于 ${escapeHtml(generatedAt.replace('T', ' ').slice(0, 19))}` : ''
  }</p>
  <input id="q" type="search" placeholder="按姓名筛选" autocomplete="off">
</header>`);

  if (groups.length === 0) {
    parts.push('<p class="empty">raw 目录里没有可用的名单与档案。</p>');
  }

  for (const group of groups) {
    parts.push(`<details class="college">
  <summary>${escapeHtml(group.name)}<em>${group.rows.length} 位，博导 ${group.doctoral} 位</em>
    <a href="${group.roster}" target="_blank" rel="noopener">原始名单页</a></summary>
  <div class="people">`);
    for (const row of group.rows) {
      const thumb = row.photo
        ? `<img src="${row.photo}" alt="" loading="lazy">`
        : `<div class="blank">${escapeHtml(row.name.slice(0, 1))}</div>`;
      parts.push(
        `    <a class="person" href="${row.profile}" data-name="${escapeHtml(row.name)}">` +
          `${thumb}<span>${escapeHtml(row.name)}</span>` +
          `<em>${row.doctoral ? '博导' : '硕导'}</em></a>`,
      );
    }
    parts.push('  </div>\n</details>');
  }

  parts.push(`<script>
  const input = document.getElementById('q');
  input.addEventListener('input', () => {
    const keyword = input.value.trim();
    for (const group of document.querySelectorAll('details.college')) {
      let visible = 0;
      for (const item of group.querySelectorAll('.person')) {
        const hit = !keyword || item.dataset.name.includes(keyword);
        item.style.display = hit ? '' : 'none';
        if (hit) visible += 1;
      }
      group.style.display = visible ? '' : 'none';
      if (keyword && visible) group.open = true;
    }
  });
</script>
</body>
</html>
`);

  const target = path.join(rawDir, 'index.html');
  fs.writeFileSync(target, parts.join('\n'), 'utf8');
  console.log(
    `目录页：${target}（${groups.length} 个学院，${totalPeople} 位导师，${totalPhotos} 张照片）`,
  );
  return target;
}

// ---- 页面内图片 ----
//
// 存档页要能看到原图，图片字节必须留在本地。主照片在 fetchProfile 里已经存成
// photo_<key>.jpg，这里只处理其余图片：校内模板装饰图，以及导师正文里引用的站外插图。
//
// 同一张图按地址去重，文件名是地址的 SHA-1，所以重复运行不会重复下载。

const IMAGE_TYPES = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg']);

function imageExt(url, contentType) {
  const clean = url.split('?')[0].split('#')[0];
  const match = /\.([a-z0-9]{2,5})$/i.exec(clean);
  if (match && IMAGE_TYPES.has(match[1].toLowerCase())) return match[1].toLowerCase();
  const byType = String(contentType || '').toLowerCase();
  if (byType.includes('webp')) return 'webp';
  if (byType.includes('gif')) return 'gif';
  if (byType.includes('bmp')) return 'bmp';
  if (byType.includes('svg')) return 'svg';
  if (byType.includes('jpeg')) return 'jpg';
  return 'png';
}

function imagesOfPage(html) {
  const list = [];
  const pattern = /<img\b[^>]*?\bsrc\s*=\s*["']([^"']+)["']/gi;
  let match;
  while ((match = pattern.exec(html)) !== null) {
    const src = match[1].replace(/&amp;/g, '&').trim();
    if (!src || /^(data:|javascript:|about:)/i.test(src)) continue;
    list.push(src);
  }
  return list;
}

/** 档案页的基址取旁注文件，名单页与目录页按已知地址拼。 */
function pageBaseOf(fileName, outDir) {
  if (fileName.startsWith('profile_')) {
    const sidecar = path.join(outDir, 'raw', `${fileName.replace(/\.html$/, '')}.url`);
    if (fs.existsSync(sidecar)) return fs.readFileSync(sidecar, 'utf8').trim();
    return BASE;
  }
  if (fileName.startsWith('roster_')) {
    return ROSTER_URL(fileName.replace('roster_', '').replace('.html', ''));
  }
  return DIRECTORY_URL;
}

async function downloadImage(url, referer) {
  const sameSite = /^https?:\/\/(gs|gsmis)\.njust\.edu\.cn\//i.test(url);
  const options = { binary: true, referer: sameSite ? ROSTER_URL('101') : referer, cookie: '' };
  if (sameSite && Date.now() - session.at > TOKEN_TTL_MS) await refreshSession();
  if (sameSite) options.cookie = cookieHeader();

  let current = url;
  for (let hop = 0; hop < 4; hop += 1) {
    let res = await request(current, options);
    if (sameSite && res.status === 412) {
      await refreshSession();
      options.cookie = cookieHeader();
      res = await request(current, options);
    }
    const location = res.headers && res.headers.location;
    if ([301, 302, 303, 307, 308].includes(res.status) && location) {
      current = new URL(location, current).toString();
      continue;
    }
    // 站外图常见防盗链：只认自己站点的 Referer。补一次再试，仍失败就认了。
    if (!sameSite && [403, 404].includes(res.status) && hop === 0) {
      options.referer = `${new URL(current).origin}/`;
      continue;
    }
    return { ...res, url: current };
  }
  throw new Error('重定向次数过多');
}

/**
 * 把页面里引用的图片补抓到 raw/img，并写流水账 images.jsonl。
 * 主照片的地址不在这里下载：它已经有 photo_<key>.jpg，重复存一份没有意义。
 */
async function fetchImages(outDir, delay) {
  const rawDir = path.join(outDir, 'raw');
  const imgDir = path.join(rawDir, 'img');
  fs.mkdirSync(imgDir, { recursive: true });

  const pages = fs
    .readdirSync(rawDir)
    .filter((name) => name.endsWith('.html') && name !== 'index.html')
    .sort();

  // 主照片地址：每份档案第一张 GetPhotoFile，排除 noimage 占位。
  const photoUrls = new Set();
  for (const name of pages) {
    if (!name.startsWith('profile_')) continue;
    const html = fs.readFileSync(path.join(rawDir, name), 'utf8');
    const photo = photoUrlOf(html);
    if (photo) photoUrls.add(photo);
  }

  // 同一个地址可能出现在多页，只留第一个引用它作为 Referer。
  const targets = new Map();
  for (const name of pages) {
    const html = fs.readFileSync(path.join(rawDir, name), 'utf8');
    const base = pageBaseOf(name, outDir);
    for (const src of imagesOfPage(html)) {
      let abs;
      try {
        abs = new URL(src, base).toString();
      } catch (_) {
        continue;
      }
      if (photoUrls.has(abs)) continue;
      if (!targets.has(abs)) targets.set(abs, base);
    }
  }

  const ledgerPath = path.join(rawDir, 'images.jsonl');
  const ledger = fs.createWriteStream(ledgerPath, { flags: 'w' });
  let saved = 0;
  let reused = 0;
  let failed = 0;
  let bytes = 0;

  for (const [url, referer] of targets) {
    const guess = `img_${digest(url)}`;
    const known = fs.existsSync(imgDir)
      ? fs.readdirSync(imgDir).find((name) => name.startsWith(guess))
      : null;
    if (known) {
      const size = fs.statSync(path.join(imgDir, known)).size;
      ledger.write(`${JSON.stringify({ url, file: known, bytes: size })}\n`);
      reused += 1;
      bytes += size;
      continue;
    }

    let res;
    try {
      res = await downloadImage(url, referer);
    } catch (error) {
      console.log(`    图片下载失败（${error.message}）：${url.slice(0, 90)}`);
      failed += 1;
      continue;
    }
    if (res.status !== 200 || !res.buffer.length) {
      console.log(`    图片取不到：${res.status}，${url.slice(0, 90)}`);
      failed += 1;
      continue;
    }
    // 防盗链与登录拦截会返回 200 加一段 HTML，这种不当图片存。
    const type = String(res.headers['content-type'] || '');
    if (type && !type.startsWith('image/')) {
      console.log(`    图片返回的不是图片（${type.split(';')[0]}）：${url.slice(0, 90)}`);
      failed += 1;
      continue;
    }

    const file = `${guess}.${imageExt(url, type)}`;
    fs.writeFileSync(path.join(imgDir, file), res.buffer);
    ledger.write(`${JSON.stringify({ url, file, bytes: res.buffer.length })}\n`);
    saved += 1;
    bytes += res.buffer.length;
    if (delay > 0) await sleep(delay);
  }

  ledger.end();
  console.log(
    `页面内图片：新增 ${saved} 张，已有 ${reused} 张，失败 ${failed} 张，合计 ${(bytes / 1048576).toFixed(2)} MB`,
  );
  return { saved, reused, failed, bytes };
}

async function main() {
  const args = parseArgs(process.argv);
  const outDir = path.resolve(args.out);
  fs.mkdirSync(path.join(outDir, 'raw'), { recursive: true });

  // 只重建目录页时不联网，也不碰已有产物。
  if (args.browseOnly) {
    writeBrowsePage(outDir);
    return;
  }

  // 只补页面内图片：不重抓任何页面，用于已有 raw 时单独跑一遍。
  if (args.imagesOnly) {
    await refreshSession();
    await fetchImages(outDir, args.delay);
    return;
  }

  const directory = await loadDirectory(outDir);
  const targets = args.yxsh
    ? directory.filter((e) => args.yxsh.includes(e.yxsh))
    : directory;
  if (targets.length === 0) throw new Error('筛选后的学院为空');

  // 抓一份记一份。manifest 只在整院抓完时落盘，中途中断会丢映射，
  // 解析段就无从知道每个档案文件对应哪个地址，所以要单独记流水账。
  const ledgerPath = path.join(outDir, 'raw', 'profiles.jsonl');
  const done = new Set();
  if (fs.existsSync(ledgerPath)) {
    for (const line of fs.readFileSync(ledgerPath, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      try {
        const item = JSON.parse(line);
        if (item.key && item.url) done.add(item.key);
      } catch (_) {
        // 中断时可能留下半行，忽略。
      }
    }
  }
  const ledger = fs.createWriteStream(ledgerPath, { flags: 'a' });

  await refreshSession();

  const manifest = { startedAt: new Date().toISOString(), colleges: [] };
  let profileBudget = args.maxProfiles > 0 ? args.maxProfiles : Infinity;
  let totalProfiles = 0;
  let totalPhotoBytes = 0;
  let skipped = 0;

  for (const entry of targets) {
    const college = { yxsh: entry.yxsh, name: entry.name, profiles: [] };
    let links;
    try {
      links = await fetchRoster(entry, outDir);
    } catch (error) {
      console.log(`  ${entry.name}：名单抓取失败（${error.message}）`);
      college.error = 'roster';
      manifest.colleges.push(college);
      continue;
    }

    for (const url of links) {
      if (args.rosterOnly) break;
      if (profileBudget <= 0) break;
      const knownKey = digest(url);
      if (done.has(knownKey) && fs.existsSync(path.join(outDir, 'raw', `profile_${knownKey}.html`))) {
        college.profiles.push({ url, key: knownKey, skipped: true });
        skipped += 1;
        continue;
      }
      try {
        const result = await fetchProfile(url, outDir);
        college.profiles.push({ url, key: result.key, photoBytes: result.photoBytes });
        ledger.write(`${JSON.stringify({ key: result.key, url, photoBytes: result.photoBytes })}\n`);
        totalProfiles += 1;
        totalPhotoBytes += result.photoBytes;
        profileBudget -= 1;
      } catch (error) {
        console.log(`    档案抓取失败（${error.message}）：${url.slice(0, 90)}`);
        college.profiles.push({ url, error: error.message });
      }
      if (args.delay > 0) await sleep(args.delay);
    }

    manifest.colleges.push(college);
    fs.writeFileSync(path.join(outDir, 'raw', 'manifest.json'), JSON.stringify(manifest, null, 2));
    console.log(
      `  ${entry.name}：本次抓 ${college.profiles.filter((p) => p.key && !p.skipped).length} 份，` +
        `跳过已有 ${college.profiles.filter((p) => p.skipped).length} 份，累计 ${totalProfiles}`,
    );
    if (profileBudget <= 0) {
      console.log('已达到 --max-profiles 上限，停止抓档案');
      break;
    }
  }

  manifest.finishedAt = new Date().toISOString();
  manifest.totalProfiles = totalProfiles;
  manifest.totalPhotoBytes = totalPhotoBytes;
  fs.writeFileSync(path.join(outDir, 'raw', 'manifest.json'), JSON.stringify(manifest, null, 2));

  ledger.end();
  console.log(
    `完成：${targets.length} 个学院，新抓 ${totalProfiles} 份档案，跳过已有 ${skipped} 份，` +
      `照片合计 ${(totalPhotoBytes / 1048576).toFixed(2)} MB`,
  );
  await fetchImages(outDir, args.delay);
  writeBrowsePage(outDir);
  console.log(`原始产物：${path.join(outDir, 'raw')}`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
