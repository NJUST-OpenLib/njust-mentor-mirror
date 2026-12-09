'use strict';

// 导师信息镜像的生成段。
//
// 输入是 fetch.js 落下来的原始产物（学院目录、名单页、档案页、照片），
// 输出是浏览页、静态详情页与 App 直接读取的 JSON。
//
// 用法：
//   node src/gen.js
//   node src/gen.js --in raw --out data
//   node src/gen.js --in raw --out /srv/mentor/public --force
//
// 产物结构：
//   index.json            学院清单、各学院人数、全部导师的扁平索引
//   roster/<yxsh>.json    单个学院的名单
//   profile/<key>.json    单个导师的档案
//   photo/<key>.webp      档案照片（缩到最长边 720 像素，质量 78）
//   roster.html           学院名单的详情外壳，按 ?yxsh= 读取 JSON
//   profile.html          导师档案的详情外壳，按 ?key= 读取 JSON
//
// 详情页不逐份生成：JSON 已经是完整数据，两个外壳共用 assets/detail.js 渲染。
// 原始存档（.source.html）仍逐份保存，它的内容与源页面一一对应，无法模板化。
//
// 稳定性约定：某份产物除了时间戳以外没有变化时，沿用上一次写下的时间戳，
// 字节完全一致，增量传输不会产生变化。内容变化的文件才重写，不再存在的
// 文件会被删除。

const fs = require('fs');
const path = require('path');

const { parseDirectory } = require('./parse/directory');
const { parseRoster, parseProfile, ParseError } = require('./parse/roster');
const { writeShells, writeHome, sanitizeSource } = require('./site');
const { toWebp, UnusablePhoto } = require('./photos');

const ROSTER_PAGE = (yxsh) => `https://gsmis.njust.edu.cn/open/DsDir_View.aspx?yxsh=${yxsh}`;
const DIRECTORY_URL = 'https://gs.njust.edu.cn/dsjs/list.htm';

function version() {
  try {
    return require('../package.json').version || '未知';
  } catch (error) {
    return '未知';
  }
}

/** 本地时间的 ISO 字符串，六位小数，与 Dart 的 toIso8601String 同形。 */
function isoNow() {
  const d = new Date();
  const p = (n, w = 2) => String(n).padStart(w, '0');
  return (
    `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}` +
    `T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}` +
    `.${p(d.getMilliseconds(), 3)}000`
  );
}

function readText(file) {
  return fs.readFileSync(file, 'utf8');
}

function readJson(file) {
  try {
    return JSON.parse(readText(file));
  } catch (error) {
    return null;
  }
}

function listFiles(dir) {
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.join(dir, entry.name))
    .sort();
}

function countFiles(dir, ext) {
  try {
    return fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isFile() && (!ext || e.name.endsWith(ext))).length;
  } catch (error) {
    return 0;
  }
}

function yxshOf(url) {
  const match = /yxsh=(\d+)/.exec(String(url || ''));
  return match ? match[1] : null;
}

/**
 * 写入 JSON。除时间戳字段外内容与已有文件一致时沿用旧时间戳，返回是否有变化。
 * 这一步是增量体积的前提：档案内容没变，字节就不变。
 *
 * payload 里给时间戳留一个占位键（值为空串），写入时只换值不动位置，
 * 保证字段顺序与既有产物一致，换运行时不会让全站文件重写一遍。
 */
function writeStable(file, payload, timeKey, now) {
  const value = { ...payload };
  value[timeKey] = now;

  if (fs.existsSync(file)) {
    const old = readJson(file);
    if (old && typeof old === 'object' && !Array.isArray(old) && typeof old[timeKey] === 'string') {
      const a = { ...old };
      delete a[timeKey];
      const b = { ...payload };
      delete b[timeKey];
      if (JSON.stringify(a) === JSON.stringify(b)) {
        const kept = { ...payload };
        kept[timeKey] = old[timeKey];
        return writeValue(file, kept);
      }
    }
  }

  return writeValue(file, value);
}

function writeValue(file, value) {
  const text = JSON.stringify(value, null, 2);
  if (fs.existsSync(file) && readText(file) === text) return false;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text, 'utf8');
  return true;
}

function normalize(file) {
  return file.replace(/\\/g, '/').replace(/^\.\//, '');
}

/** 删除本次没有产出的文件，避免学院合并、档案下线后留下孤儿文件。 */
function removeStale(outDir, expected) {
  const keep = new Set([...expected].map(normalize));
  let removed = 0;
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
        continue;
      }
      if (keep.has(normalize(full))) continue;
      fs.unlinkSync(full);
      removed += 1;
    }
  };
  walk(outDir);
  return removed;
}

function directorySize(dir) {
  let total = 0;
  const walk = (current) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) walk(full);
      else total += fs.statSync(full).size;
    }
  };
  walk(dir);
  return total;
}

function countAllFiles(dir) {
  let total = 0;
  const walk = (current) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) walk(full);
      else total += 1;
    }
  };
  walk(dir);
  return total;
}

/**
 * 写原始页面存档。净化后内容一致就跳过，避免每次重写 129 MB。
 * ctx 告诉净化函数怎么把图片指到本地：主照片、已下载的页面图片、以及存档文件的相对前缀。
 */
function copySource(from, to, ctx) {
  const text = sanitizeSource(fs.readFileSync(from, 'utf8'), ctx);
  if (fs.existsSync(to) && fs.readFileSync(to, 'utf8') === text) return;
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.writeFileSync(to, text, 'utf8');
}

/**
 * 转码一张照片并落盘，返回 WebP 字节数。
 *
 * 同样的输入与参数编出来的字节是确定的，所以先编码再和已有文件比对，
 * 一致就不重写。这样重复运行不会产生变化，也不需要额外的状态文件。
 */
async function writeWebp(from, to) {
  const out = await toWebp(fs.readFileSync(from));
  if (fs.existsSync(to) && fs.readFileSync(to).equals(out)) return out.length;
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.writeFileSync(to, out);
  return out.length;
}

function mb(bytes) {
  return `${(bytes / 1048576).toFixed(2)} MB`;
}

/** 小节序列化：fields 与 items 为空时不写该键，与既有产物一致。 */
function sectionToJson(section) {
  const out = { caption: section.caption };
  if (section.fields && section.fields.length) out.fields = section.fields;
  if (section.items && section.items.length) out.items = section.items;
  return out;
}

async function main(argv) {
  let inDir = 'raw';
  let outDir = 'data';
  let siteRoot = '';
  let force = false;
  let source = true;

  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i];
    if (key === '--force') {
      force = true;
      continue;
    }
    if (key === '--no-source') {
      source = false;
      continue;
    }
    const value = i + 1 < argv.length ? argv[i + 1] : '';
    i += 1;
    if (key === '--in') inDir = value;
    else if (key === '--out') outDir = value;
    else if (key === '--site') siteRoot = value;
    else {
      console.error(`未知参数 ${key}`);
      process.exit(2);
    }
  }

  // 全程用绝对路径：静态页与清理逻辑要跨两个目录比较路径。
  inDir = path.resolve(inDir);
  outDir = path.resolve(outDir);
  siteRoot = siteRoot ? path.resolve(siteRoot) : path.dirname(outDir);

  if (!fs.existsSync(inDir)) {
    console.error(`输入目录不存在：${inDir}`);
    process.exit(1);
  }
  for (const name of ['roster', 'profile', 'photo']) {
    fs.mkdirSync(path.join(outDir, name), { recursive: true });
  }

  const manifestFile = path.join(inDir, 'manifest.json');
  if (!fs.existsSync(manifestFile)) {
    console.error('缺少 manifest.json，先跑 fetch.js');
    process.exit(1);
  }
  const manifest = readJson(manifestFile) || {};
  const now = isoNow();

  const expected = new Set([path.join(outDir, 'index.json')]);

  // ---- 页面内图片 ----
  // 存档里的图片必须能在本地打开。主照片走 photo/<key>.webp，其余走 img/<sha1>.<ext>，
  // 花名册在 fetch.js 的 images.jsonl 里。
  const imageByUrl = new Map();
  let imageCount = 0;
  let imageBytes = 0;
  const imagesFile = path.join(inDir, 'images.jsonl');
  if (fs.existsSync(imagesFile)) {
    for (const line of readText(imagesFile).split('\n')) {
      if (!line.trim()) continue;
      let item;
      try {
        item = JSON.parse(line);
      } catch (error) {
        continue;
      }
      if (!item || !item.url || !item.file) continue;
      const from = path.join(inDir, 'img', item.file);
      if (!fs.existsSync(from)) continue;
      const to = path.join(outDir, 'img', item.file);
      fs.mkdirSync(path.dirname(to), { recursive: true });
      const size = fs.statSync(from).size;
      if (!fs.existsSync(to) || fs.statSync(to).size !== size) fs.copyFileSync(from, to);
      expected.add(to);
      imageByUrl.set(item.url, item.file);
      imageCount += 1;
      imageBytes += size;
    }
  }

  // ---- 学院目录 ----
  const directoryFile = path.join(inDir, 'directory.html');
  if (!fs.existsSync(directoryFile)) {
    console.error('缺少 directory.html，先跑 fetch.js');
    process.exit(1);
  }
  const colleges = parseDirectory(readText(directoryFile));
  if (!colleges.length) {
    console.error('学院目录解析为空，页面结构可能变了');
    process.exit(1);
  }
  const nameByYxsh = new Map();
  for (const college of colleges) {
    const yxsh = yxshOf(college.url);
    if (yxsh) nameByYxsh.set(yxsh, college.name);
  }
  console.log(`学院目录：${colleges.length} 个学院`);

  // 学院目录页也留一份原文。
  if (source) {
    const archive = path.join(outDir, 'index.source.html');
    copySource(directoryFile, archive, {
      baseUrl: DIRECTORY_URL,
      images: imageByUrl,
      imgPrefix: 'img/',
    });
    expected.add(archive);
  }

  // ---- 名单 ----
  // 档案用 url 到 key 的映射，取自 fetch.js 的流水账；manifest 只在整院抓完时
  // 落盘，中途中断会缺映射，所以以流水账为准、manifest 兜底。
  const keyByUrl = new Map();
  const ledgerFile = path.join(inDir, 'profiles.jsonl');
  if (fs.existsSync(ledgerFile)) {
    for (const line of readText(ledgerFile).split('\n')) {
      if (!line.trim()) continue;
      try {
        const item = JSON.parse(line);
        if (item && item.url && item.key) keyByUrl.set(item.url, item.key);
      } catch (error) {
        // 中断时可能留下半行。
      }
    }
  }
  for (const college of Array.isArray(manifest.colleges) ? manifest.colleges : []) {
    for (const item of Array.isArray(college.profiles) ? college.profiles : []) {
      if (item && item.url && item.key && !keyByUrl.has(item.url)) {
        keyByUrl.set(item.url, item.key);
      }
    }
  }
  const urlByKey = new Map();
  for (const [url, key] of keyByUrl) if (!urlByKey.has(key)) urlByKey.set(key, url);

  const people = [];
  const collegeSummaries = [];
  let rosterCount = 0;

  const rosterFiles = listFiles(inDir).filter((file) =>
    path.basename(file).startsWith('roster_'),
  );

  // 输入不完整时绝不覆盖已有产物：学院数比已有的少，说明这次只抓了部分学院
  // 或者名单页解析失败，继续写下去会把镜像删掉一大半。
  const existingRosters = countFiles(path.join(outDir, 'roster'), '.json');
  if (!force && existingRosters > 0 && rosterFiles.length < existingRosters) {
    console.error(
      `本次只有 ${rosterFiles.length} 个学院的名单，已有 ${existingRosters} 个。` +
        '输入不完整时不要覆盖已有产物，确认要覆盖请加 --force',
    );
    process.exit(3);
  }

  for (const file of rosterFiles) {
    const base = path.basename(file);
    const yxsh = base.replace('roster_', '').replace('.html', '');
    const name = nameByYxsh.get(yxsh) || '';
    const pageUrl = ROSTER_PAGE(yxsh);

    let disciplines;
    try {
      disciplines = parseRoster(readText(file), pageUrl);
    } catch (error) {
      if (!(error instanceof ParseError)) throw error;
      console.error(`  ${yxsh} ${name}：解析失败（${error.message}）`);
      collegeSummaries.push({ yxsh, name, error: 'parse' });
      continue;
    }

    // 名单里带上学院标识与每个导师的档案键：详情外壳只读这一份 JSON 就能把
    // 页面渲染完整，不必再去取总索引。
    for (const discipline of disciplines) {
      for (const supervisor of discipline.supervisors) {
        const key = keyByUrl.get(supervisor.url);
        if (key) supervisor.key = key;
      }
    }

    const rosterPayload = {
      fetchedAt: '',
      yxsh,
      name,
      disciplines,
      sourceUrl: pageUrl,
    };
    const outPath = path.join(outDir, 'roster', `${yxsh}.json`);
    writeStable(outPath, rosterPayload, 'fetchedAt', now);
    expected.add(outPath);

    // 原始名单页存档，与 JSON、渲染页同目录，文件名只多一段 .source。
    if (source) {
      const archive = path.join(outDir, 'roster', `${yxsh}.source.html`);
      copySource(file, archive, {
        baseUrl: pageUrl,
        images: imageByUrl,
        imgPrefix: '../img/',
      });
      expected.add(archive);
    }
    rosterCount += 1;

    let supervisors = 0;
    for (const discipline of disciplines) {
      for (const supervisor of discipline.supervisors) {
        const person = {
          name: supervisor.name,
          yxsh,
          college: name,
          discipline: discipline.discipline,
          doctoral: supervisor.doctoral,
          // 档案页地址。浏览页要显示它，档案没抓到的导师也要有地址可查。
          url: supervisor.url,
        };
        if (supervisor.key) person.key = supervisor.key;
        people.push(person);
        supervisors += 1;
      }
    }

    collegeSummaries.push({
      yxsh,
      name,
      disciplines: disciplines.length,
      supervisors,
      url: pageUrl,
    });
    console.log(
      `  ${name || yxsh}：${disciplines.length} 个学科，${supervisors} 位导师`,
    );
  }

  // ---- 档案 ----
  // 只在全部学院名单都解析成功时才清理孤儿档案：某个学院的名单页解析失败时，
  // 它的导师不会进索引，此时按索引裁剪会把整院的档案误删。
  const pruneOrphans = rosterCount === rosterFiles.length;
  const referencedKeys = new Set();
  const personByKey = new Map();
  for (const person of people) {
    if (!person.key) continue;
    referencedKeys.add(person.key);
    personByKey.set(person.key, person);
  }

  let orphan = 0;
  let profileCount = 0;
  let photoCount = 0;
  let photoBytes = 0;
  let changed = 0;
  let skippedPhotos = 0;

  const profileFiles = listFiles(inDir).filter(
    (file) => path.basename(file).startsWith('profile_') && file.endsWith('.html'),
  );

  const existingProfiles = countFiles(path.join(outDir, 'profile'), '.json');
  if (!force && existingProfiles > 0 && profileFiles.length < existingProfiles) {
    console.error(
      `本次只有 ${profileFiles.length} 份档案，已有 ${existingProfiles} 份。` +
        '输入不完整时不要覆盖已有产物，确认要覆盖请加 --force',
    );
    process.exit(3);
  }

  let unmapped = 0;
  for (const file of profileFiles) {
    const key = path.basename(file).replace('profile_', '').replace('.html', '');
    // 地址优先取档案旁边的旁注文件，其次流水账，最后 manifest。
    const sidecar = path.join(inDir, `profile_${key}.url`);
    const url = fs.existsSync(sidecar) ? readText(sidecar).trim() : urlByKey.get(key);
    if (!url) {
      unmapped += 1;
      continue;
    }
    if (pruneOrphans && !referencedKeys.has(key)) {
      // 名单里已经没有这个人，档案留着也没人点得到。
      orphan += 1;
      continue;
    }

    let profile;
    try {
      profile = parseProfile(readText(file), url);
    } catch (error) {
      if (!(error instanceof ParseError)) throw error;
      console.error(`  档案 ${key}：解析失败（${error.message}）`);
      continue;
    }

    const outPath = path.join(outDir, 'profile', `${key}.json`);
    // sourceUrl 是档案在源站的地址，页面要把它显示出来，便于对照原文。
    // 学院与学科写进档案本身，详情外壳取这一份 JSON 就能渲染完整的页面。
    const draft = { fetchedAt: '', name: profile.name };
    const person = personByKey.get(key);
    if (person) {
      draft.yxsh = person.yxsh;
      draft.college = person.college;
      draft.discipline = person.discipline;
      draft.doctoral = person.doctoral;
    }
    draft.sections = profile.sections.map(sectionToJson);
    if (profile.updatedAt) draft.updatedAt = profile.updatedAt;
    if (profile.photoUrl) draft.photoUrl = profile.photoUrl;
    draft.sourceUrl = url;
    if (writeStable(outPath, draft, 'fetchedAt', now)) changed += 1;
    expected.add(outPath);
    profileCount += 1;

    const photoFile = path.join(inDir, `photo_${key}.jpg`);
    // 没有照片的档案不产出照片文件：页面里那张是 noimage.gif 占位图。
    let photoHref = '';
    if (profile.photoUrl && fs.existsSync(photoFile)) {
      try {
        const target = path.join(outDir, 'photo', `${key}.webp`);
        const bytes = await writeWebp(photoFile, target);
        expected.add(target);
        photoCount += 1;
        photoBytes += bytes;
        photoHref = `../photo/${key}.webp`;
      } catch (error) {
        if (!(error instanceof UnusablePhoto)) throw error;
        skippedPhotos += 1;
        console.error(`  照片 ${key}：${error.message}，已跳过`);
      }
    }

    // 原始档案页存档，用于与渲染结果逐字对照。存档里的图片指到本地：
    // 主照片用刚写好的 webp，其余用 img/ 下已下载的文件。
    if (source) {
      const archive = path.join(outDir, 'profile', `${key}.source.html`);
      copySource(file, archive, {
        baseUrl: url,
        images: imageByUrl,
        imgPrefix: '../img/',
        photoUrl: profile.photoUrl,
        photoHref,
      });
      expected.add(archive);
    }
  }

  // ---- 总索引 ----
  const index = { generatedAt: '', colleges: collegeSummaries, people };
  writeStable(path.join(outDir, 'index.json'), index, 'generatedAt', now);

  // ---- 详情外壳 ----
  // 只有两个固定的 HTML 外壳，逐份详情不再生成。
  const shellFiles = writeShells({ siteRoot, dataDir: outDir });
  for (const file of shellFiles) {
    if (file.startsWith(outDir)) expected.add(file);
  }

  // ---- 清理残留 ----
  const removed = removeStale(outDir, expected);

  // ---- 统计与首页 ----
  // 首页与接口页要显示总量，所以放在详情页之后统计。两者自身的大小按上一次的估算，
  // 误差在两页之内，不影响阅读。
  const sizeOf = (file, fallback) => (fs.existsSync(file) ? fs.statSync(file).size : fallback);
  const homeFile = path.join(siteRoot, 'index.html');
  const apiFile = path.join(siteRoot, 'api.html');
  const extraFiles = [];
  for (const name of ['assets/site.css', 'assets/detail.js', 'browse.html']) {
    const file = path.join(siteRoot, name);
    if (fs.existsSync(file)) extraFiles.push(file);
  }
  const dataBytes = directorySize(outDir);
  let extraBytes = 0;
  for (const file of extraFiles) extraBytes += fs.statSync(file).size;

  const stats = {
    generatedAt: now,
    fetchStartedAt: manifest.startedAt,
    fetchFinishedAt: manifest.finishedAt,
    catalogColleges: colleges.length,
    collegeCount: rosterCount,
    failedColleges: collegeSummaries.filter((item) => item.error).length,
    disciplineCount: collegeSummaries.reduce((sum, item) => sum + (item.disciplines || 0), 0),
    supervisorCount: people.length,
    profileCount,
    photoCount,
    photoBytes,
    unmapped,
    orphan,
    version: version(),
    totalBytes: dataBytes + extraBytes + sizeOf(homeFile, 16384) + sizeOf(apiFile, 8192),
    totalFiles: countAllFiles(outDir) + extraFiles.length + 2,
  };
  writeHome({ siteRoot, index, stats });

  console.log('');
  if (unmapped > 0) {
    console.error(`${unmapped} 份档案缺少地址旁注，已跳过；重跑 fetch.js 可补齐`);
  }
  console.log(
    `名单 ${rosterCount} 份，档案 ${profileCount} 份，照片 ${photoCount} 张（${mb(photoBytes)}）`,
  );
  if (skippedPhotos > 0) console.error(`无法解码的照片 ${skippedPhotos} 张，未产出`);
  console.log(`导师索引 ${people.length} 条，详情外壳 ${shellFiles.length} 个`);
  if (orphan > 0) console.log(`名单里已不存在的档案 ${orphan} 份，未产出`);
  console.log(`本次内容变化的档案 ${changed} 份，删除残留 ${removed} 个文件`);
  console.log(`产物总计 ${mb(stats.totalBytes)}，数据目录：${outDir}`);
}

main(process.argv.slice(2)).catch((error) => {
  console.error(error);
  process.exit(1);
});
