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
// 必须在垫片就位之后才 require。
const { jsdomFromText } = require('sdenv');

function parseArgs(argv) {
  const args = {
    out: '.',
    yxsh: null,
    maxProfiles: 0,
    delay: 150,
    rosterOnly: false,
  };
  for (let i = 2; i < argv.length; i += 1) {
    const key = argv[i];
    if (key === '--roster-only') {
      args.rosterOnly = true;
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
    https
      .get(url, { headers }, (res) => {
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

  const entries = [];
  const pattern =
    /href="https?:\/\/gsmis\.njust\.edu\.cn\/open\/DsDir_View\.aspx\?yxsh=(\d+)"[^>]*>([\s\S]*?)<\/a>/g;
  let match;
  while ((match = pattern.exec(res.text)) !== null) {
    const name = match[2].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
    if (!name) continue;
    if (entries.some((e) => e.yxsh === match[1])) continue;
    entries.push({ yxsh: match[1], name });
  }
  if (entries.length === 0) throw new Error('学院目录里没有解析到学院链接');
  console.log(`学院目录：${entries.length} 个学院`);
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

async function main() {
  const args = parseArgs(process.argv);
  const outDir = path.resolve(args.out);
  fs.mkdirSync(path.join(outDir, 'raw'), { recursive: true });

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
  console.log(`原始产物：${path.join(outDir, 'raw')}`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
