'use strict';

// 静态站点生成。
//
// 产物只有两种：JSON，以及两个按地址参数读取 JSON 的 HTML 外壳。
// 详情不再逐份生成 HTML——JSON 已经是完整数据，外壳复用它渲染即可。
//
//   data/roster/<yxsh>.json    +  data/roster.html?yxsh=<yxsh>
//   data/profile/<key>.json    +  data/profile.html?key=<key>
//   data/photo/<key>.webp
//
// 外壳需要 HTTP 环境：以 file:// 打开时浏览器会拦掉 fetch。
// 原始存档（.source.html）仍是逐份文件，因为它的内容和源页面一一对应，无法模板化。

const fs = require('fs');
const path = require('path');
const cheerio = require('cheerio');

// 存档页的基础样式。源页面的外链样式表与脚本全部去掉，只留结构与文字，
// 这里补一层最小排版，保证在本地直接打开就能读。
const ARCHIVE_CSS = `body{
  font:15px/1.65 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;
  color:#1b1b1f; background:#fff; margin:0; padding:0 0 48px;
}
.archive-note{
  background:#ecebf8; color:#4f4a9e; border-bottom:1px solid #d8d6ef;
  padding:10px 16px; font-size:13px; margin-bottom:18px;
}
table{border-collapse:collapse; max-width:100%}
td,th{border:1px solid #ddd; padding:6px 8px; vertical-align:top}
img{max-width:100%; height:auto}
a{color:#4f4a9e}
input,textarea,select{font:inherit; max-width:100%}
`;

const ARCHIVE_NOTE =
  '抓取时的原始页面存档。外部样式表与脚本已移除，所以排版与源页面不同；图片已下载到本地，少数取不到的仍指向源地址。';

// 透明占位图。源站的图片路径在镜像里不存在，留着会出破图，也会产生外部请求。
const TRANSPARENT_GIF =
  'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';

function resolveUrl(src, base) {
  try {
    return new URL(src, base).toString();
  } catch (error) {
    return null;
  }
}

/**
 * 把抓到的原始页面处理成本地可读的存档。
 *
 * 去掉 script、iframe、外链样式表与内联事件，保留 DOM 结构与文字。
 * 图片指到本地文件：主照片用 photo/<key>.webp，页面内其余图片用 img/<sha1>.<ext>。
 * 抓不到的站外图保留原地址，地址本身不可取的（file:// 之类，源站自己就是破图）
 * 换成占位图并把原地址留在 data-original-src。
 *
 * @param {string} html 原始页面
 * @param {{baseUrl?: string, images?: Map<string,string>, imgPrefix?: string,
 *          photoUrl?: string, photoHref?: string}} ctx
 */
function sanitizeSource(html, ctx = {}) {
  const $ = cheerio.load(html);
  const images = ctx.images || new Map();
  const prefix = ctx.imgPrefix || '';

  $('script, noscript, iframe, object, embed, base, link').remove();

  $('*').each((index, element) => {
    const attribs = element.attribs || {};
    for (const name of Object.keys(attribs)) {
      if (name.startsWith('on')) delete attribs[name];
    }
  });

  $('img').each((index, element) => {
    const attribs = element.attribs || {};
    const raw = attribs.src;
    // srcset 与 lazy 属性可能指向远端地址，一并去掉，只留 src。
    delete attribs.srcset;
    delete attribs['data-src'];
    delete attribs.loading;
    if (!raw || raw.startsWith('data:')) return;

    const abs = resolveUrl(raw.replace(/&amp;/g, '&'), ctx.baseUrl);

    // 档案主照片：已经有转好的 webp，不用再存一份原图。
    if (abs && ctx.photoUrl && ctx.photoHref && abs === ctx.photoUrl) {
      attribs.src = ctx.photoHref;
      return;
    }

    const file = abs ? images.get(abs) : null;
    if (file) {
      attribs.src = `${prefix}${file}`;
      return;
    }

    // 站外图抓不到（防盗链、已失效）时保留原地址，交给浏览器再试一次。
    if (abs && /^https?:/i.test(abs)) {
      attribs.src = abs;
      return;
    }

    attribs['data-original-src'] = raw;
    attribs.src = TRANSPARENT_GIF;
  });

  // 样式块里可能还有 @import，去掉避免再去拉外部资源；url() 一并清掉。
  $('style').each((index, element) => {
    const text = $(element)
      .text()
      .replace(/@import[^;]+;/gi, '')
      .replace(/url\([^)]*\)/gi, 'none');
    $(element).text(text);
  });

  $('head').prepend('<meta charset="utf-8">');
  $('head').append(`<style>${ARCHIVE_CSS}</style>`);
  $('body').prepend(`<div class="archive-note">${ARCHIVE_NOTE}</div>`);

  return $.html();
}

const CSS = `:root{
  --bg:#f5f5f7; --panel:#fff; --panel-2:#fafafb; --text:#1b1b1f; --muted:#6b6b75;
  --line:#e5e5ea; --accent:#4f4a9e; --accent-soft:#ecebf8; --radius:12px;
}
@media (prefers-color-scheme: dark){
  :root{
    --bg:#141416; --panel:#1c1c20; --panel-2:#202025; --text:#ececf1; --muted:#9a9aa6;
    --line:#2c2c33; --accent:#a79df2; --accent-soft:#2a2740;
  }
}
*{box-sizing:border-box}
html,body{margin:0;padding:0}
body{
  background:var(--bg); color:var(--text);
  font:15px/1.65 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;
  -webkit-font-smoothing:antialiased;
}
a{color:var(--accent);text-decoration:none}
a:hover{text-decoration:underline}
code{
  font:13px/1.5 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;
  background:var(--panel-2); border:1px solid var(--line); border-radius:6px;
  padding:1px 5px; word-break:break-all;
}
.wrap{max-width:1000px;margin:0 auto;padding:0 20px 64px}
header.top{padding:36px 0 20px}
header.top h1{margin:0 0 8px;font-size:24px;font-weight:600;letter-spacing:.2px}
.lede{margin:0;color:var(--muted);font-size:14px;max-width:62em}
h2{font-size:16px;font-weight:600;margin:0 0 12px}
.card{
  background:var(--panel);border:1px solid var(--line);border-radius:var(--radius);
  padding:18px 20px;margin-bottom:14px;
}
.card > :last-child{margin-bottom:0}
dl.status{display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:14px 18px;margin:0}
dl.status div{margin:0}
dl.status dt{color:var(--muted);font-size:12px;margin-bottom:2px}
dl.status dd{margin:0;font-size:17px;font-weight:600;font-variant-numeric:tabular-nums}
table.grid{width:100%;border-collapse:collapse;font-size:14px}
table.grid th{
  text-align:left;font-weight:600;color:var(--muted);font-size:12px;
  padding:8px 10px 8px 0;border-bottom:1px solid var(--line);white-space:nowrap;
}
table.grid td{padding:9px 10px 9px 0;border-bottom:1px solid var(--line);vertical-align:top}
table.grid tr:last-child td{border-bottom:0}
table.grid td:first-child{white-space:nowrap}
.table-wrap{margin-top:14px;overflow-x:auto;-webkit-overflow-scrolling:touch}
.card h2 + .table-wrap{margin-top:0}
.note{color:var(--muted);font-size:13px;margin:10px 0 0}
pre{
  margin:12px 0 0;padding:12px 14px;background:var(--panel-2);border:1px solid var(--line);
  border-radius:10px;overflow-x:auto;
}
pre code{background:transparent;border:0;padding:0;font-size:13px}
ol.rules,ul.plain{margin:0;padding-left:1.4em}
ol.rules li,ul.plain li{margin:0 0 8px}
ol.rules li:last-child,ul.plain li:last-child{margin-bottom:0}
nav.crumbs{font-size:13px;color:var(--muted);padding:22px 0 0}
nav.crumbs a{color:var(--muted)}
nav.crumbs a:hover{color:var(--accent)}
.person-list{display:flex;flex-wrap:wrap;gap:6px 14px;margin:0;padding:0;list-style:none}
.person-list li{font-size:14px}
.group-head{font-size:12px;font-weight:600;letter-spacing:.12em;color:var(--muted);margin:0 0 9px}
hr.group-sep{border:0;border-top:1px solid var(--line);margin:16px 0 14px}
.tag{
  display:inline-block;font-size:12px;line-height:1.6;padding:0 7px;border-radius:6px;
  border:1px solid var(--line);color:var(--muted);vertical-align:1px;
}
.tag.doc{color:var(--accent);border-color:color-mix(in srgb,var(--accent) 40%,transparent);background:var(--accent-soft)}
.mentor-head{display:flex;gap:18px;align-items:flex-start;padding:22px 0 6px}
.mentor-head img{width:91px;height:113px;object-fit:cover;border-radius:8px;border:1px solid var(--line);flex:none}
.mentor-head .initial{
  width:91px;height:113px;border-radius:8px;flex:none;display:flex;align-items:center;
  justify-content:center;font-size:34px;font-weight:600;background:var(--accent-soft);color:var(--accent);
}
.mentor-head h1{margin:0 0 6px;font-size:22px;font-weight:600}
.mentor-head .where{margin:0;color:var(--muted);font-size:14px}
dl.source{
  display:grid;grid-template-columns:6em 1fr;gap:8px 12px;margin:16px 0 0;padding:12px 14px;
  background:var(--panel-2);border:1px solid var(--line);border-radius:10px;font-size:13px;
}
dl.source dt{color:var(--muted)}
dl.source dd{margin:0;word-break:break-all}
section.block{margin:22px 0 0}
section.block h2{font-size:14px;padding-left:9px;border-left:3px solid var(--accent);margin-bottom:10px}
dl.fields{display:grid;grid-template-columns:7em 1fr;gap:8px 12px;margin:0}
dl.fields dt{color:var(--muted);font-size:13px}
dl.fields dd{margin:0;font-size:14px;word-break:break-word}
.items p{margin:0 0 8px;font-size:14px;word-break:break-word}
table.items{width:100%;border-collapse:collapse;font-size:13px;margin:0 0 8px}
table.items td{border-bottom:1px solid var(--line);padding:7px 8px 7px 0;vertical-align:top;word-break:break-word}
table.items tr:last-child td{border-bottom:0}
footer.foot{color:var(--muted);font-size:12px;padding:32px 2px 0;line-height:1.9}
.hint{color:var(--muted);font-size:13px}
/* 首页 */
.hero{padding:72px 0 8px;max-width:44em}
.hero h1{margin:0 0 14px;font-size:clamp(26px,5.2vw,40px);line-height:1.28;font-weight:700;letter-spacing:-.4px}
.hero p{margin:0 0 26px;color:var(--muted);font-size:clamp(15px,2.4vw,17px)}
.actions{display:flex;flex-wrap:wrap;gap:10px}
.btn{display:inline-flex;align-items:center;justify-content:center;height:44px;padding:0 22px;border-radius:10px;border:1px solid transparent;font-size:15px;font-weight:500}
.btn:hover{text-decoration:none}
.btn.primary{background:var(--accent);color:#fff}
.btn.primary:hover{filter:brightness(1.08)}
.btn.ghost{background:var(--panel);border-color:var(--line);color:var(--text)}
.btn.ghost:hover{border-color:var(--accent);color:var(--accent)}
dl.facts{display:grid;grid-template-columns:repeat(auto-fit,minmax(110px,1fr));gap:16px 20px;margin:36px 0 0;padding:20px 0;border-top:1px solid var(--line);border-bottom:1px solid var(--line)}
dl.facts div{margin:0}
dl.facts dt{color:var(--muted);font-size:12px;margin-bottom:3px}
dl.facts dd{margin:0;font-size:20px;font-weight:600;font-variant-numeric:tabular-nums}
.section-head{display:flex;flex-wrap:wrap;align-items:baseline;justify-content:space-between;gap:6px 14px;margin:44px 0 14px}
.section-head h2{margin:0;font-size:17px}
.section-head .more{font-size:13px;color:var(--muted)}
.features{display:grid;grid-template-columns:repeat(auto-fit,minmax(230px,1fr));gap:12px}
.feature{background:var(--panel);border:1px solid var(--line);border-radius:var(--radius);padding:18px 20px}
.feature h3{margin:0 0 6px;font-size:15px;font-weight:600}
.feature p{margin:0;color:var(--muted);font-size:14px;line-height:1.6}
.college-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:10px}
.college-card{display:flex;flex-direction:column;gap:3px;padding:14px 16px;background:var(--panel);border:1px solid var(--line);border-radius:10px;color:var(--text)}
.college-card:hover{text-decoration:none;border-color:var(--accent)}
.college-card b{font-size:15px;font-weight:600;line-height:1.4}
.college-card span{color:var(--muted);font-size:12px}
.about p{color:var(--muted);font-size:14px;margin:0 0 10px;max-width:52em}
.about p:last-child{margin-bottom:0}
@media (max-width:640px){
  header.top{padding:24px 0 14px}
  header.top h1{font-size:20px}
  .mentor-head img,.mentor-head .initial{width:72px;height:90px;font-size:26px}
  dl.status{grid-template-columns:repeat(2,1fr)}
  .hero{padding:44px 0 4px}
  .actions .btn{flex:1 1 100%}
  .section-head{margin:34px 0 12px}
  dl.facts{gap:14px}
  dl.facts dd{font-size:18px}
  .features{grid-template-columns:1fr}
  .feature{padding:16px}
  .college-grid{grid-template-columns:repeat(auto-fill,minmax(140px,1fr));gap:8px}
  .college-card{padding:12px;gap:2px}
  .table-wrap table.grid{min-width:520px}
  .college-card b{font-size:14px}
}
`;

// 详情页外壳的渲染脚本。两个页面共用：脚本按 body 上的 data-mode 决定读哪份 JSON。
// 这里不用模板字符串，避免和外层的模板字符串互相干扰。
const DETAIL_JS = `(function () {
  'use strict';

  var mode = document.body.getAttribute('data-mode');
  var root = document.getElementById('root');
  var params = new URLSearchParams(location.search);

  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (ch) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
    });
  }

  function pad(n) {
    return String(n).length < 2 ? '0' + n : String(n);
  }

  function fmtTime(iso) {
    if (!iso) return '未记录';
    var d = new Date(iso);
    if (isNaN(d.getTime())) return '未记录';
    return d.getFullYear() + '年' + (d.getMonth() + 1) + '月' + d.getDate() + '日 ' +
      pad(d.getHours()) + ':' + pad(d.getMinutes());
  }

  // 源页面的「更新日期」本来就是 2026年2月23日。若某份写成 2026-02-23，展示时也转成中文写法。
  // JSON 里保留原文。
  function fmtSourceDate(text) {
    var raw = String(text || '');
    if (raw.indexOf('-') < 1) return raw;
    var parts = raw.slice(0, 10).split('-');
    if (parts.length !== 3) return raw;
    return Number(parts[0]) + '年' + Number(parts[1]) + '月' + Number(parts[2]) + '日';
  }

  // 两个字符串的字符重合度，用来判断院系名是不是学院名的另一种写法。
  function overlapRatio(a, b) {
    var pool = {};
    var i;
    for (i = 0; i < b.length; i += 1) {
      var ch = b.charAt(i);
      pool[ch] = (pool[ch] || 0) + 1;
    }
    var hit = 0;
    for (i = 0; i < a.length; i += 1) {
      var one = a.charAt(i);
      if (pool[one]) {
        pool[one] -= 1;
        hit += 1;
      }
    }
    return hit / Math.max(a.length, b.length);
  }

  // 卡片标题右侧的院系名。页头已经是学院名，这里只补页头没有的部分：
  // 与学院名完全重复、或只差一个括号别称时不显示；带下属单位时只留剩余部分，
  // 例如「材料科学与工程学院/格莱特研究院」显示成「格莱特研究院」。
  function collegeNote(department, college) {
    var norm = function (value) {
      return String(value || '').replace(/\\s/g, '');
    };
    var dept = norm(department);
    var name = norm(college);
    if (!dept || !name) return '';
    var variants = [name, name.replace(/[（(][^）)]*[）)]/g, '')];
    var rest = dept;
    for (var i = 0; i < variants.length; i += 1) {
      var variant = variants[i];
      if (variant && dept.indexOf(variant) === 0) {
        rest = dept.slice(variant.length).replace(/^[\\/／·、,，\\s]+/, '');
        break;
      }
    }
    if (!rest) return '';
    // 源站把同一个单位写成两种名字时也算重复，例如学院叫「瞬态物理国家重点实验室」，
    // 院系字段写的是「瞬态物理全国重点实验室」。
    if (rest.length >= 3 && overlapRatio(rest, name) >= 0.7) return '';
    return rest;
  }

  function fail(message) {
    root.innerHTML = '<nav class="crumbs"><a href="../index.html">导师信息镜像</a></nav>' +
      '<p class="hint" style="padding:24px 0">' + esc(message) + '</p>';  }

  function load(url, done) {
    fetch(url, { cache: 'no-cache' })
      .then(function (res) {
        if (!res.ok) throw new Error('HTTP ' + res.status + '，' + url);
        return res.json();
      })
      .then(done)
      .catch(function (error) {
        fail('读取失败：' + error.message + '。详情页需要 HTTP 环境，直接以 file:// 打开时浏览器会拦住数据读取。');
      });
  }

  function sectionBlocks(sections) {
    var html = [];
    (sections || []).forEach(function (section) {
      var fields = section.fields || [];
      var items = section.items || [];
      if (!fields.length && !items.length) return;
      var body = '';
      if (fields.length) {
        body += '<dl class="fields">';
        fields.forEach(function (field) {
          body += '<dt>' + esc(field.label) + '</dt><dd>' + esc(field.value) + '</dd>';
        });
        body += '</dl>';
      }
      if (items.length) {
        var multi = items.some(function (row) { return row.length > 1; });
        if (multi) {
          body += '<table class="items">';
          items.forEach(function (row) {
            body += '<tr>';
            row.forEach(function (cell) { body += '<td>' + esc(cell) + '</td>'; });
            body += '</tr>';
          });
          body += '</table>';
        } else {
          body += '<div class="items">';
          items.forEach(function (row) { body += '<p>' + esc(row.join(' ')) + '</p>'; });
          body += '</div>';
        }
      }
      html.push('<section class="block"><h2>' + esc(section.caption || '基本情况') + '</h2>' + body + '</section>');
    });
    return html.join('');
  }

  function renderRoster(yxsh) {
    load('roster/' + yxsh + '.json', function (roster) {
      var name = roster.name || yxsh;
      document.title = name + ' 导师名单';

      var disciplines = roster.disciplines || [];
      var total = 0;
      var cards = disciplines.map(function (discipline) {
        var supervisors = discipline.supervisors || [];
        total += supervisors.length;
        function list(match) {
          var items = supervisors.filter(match).map(function (supervisor) {
            var label = esc(supervisor.name);
            var link = supervisor.key
              ? '<a href="profile.html?key=' + encodeURIComponent(supervisor.key) + '">' + label + '</a>'
              : '<a href="' + esc(supervisor.url) + '" target="_blank" rel="noreferrer noopener">' + label + '</a>';
            return '<li>' + link + '</li>';
          }).join('');
          return items ? '<ul class="person-list">' + items + '</ul>' : '';
        }
        function group(caption, items) {
          return items ? '<div class="group"><h3 class="group-head">' + caption + '</h3>' + items + '</div>' : '';
        }
        var docs = list(function (supervisor) { return !!supervisor.doctoral; });
        var masters = list(function (supervisor) { return !supervisor.doctoral; });
        var body = group('博导', docs);
        if (docs && masters) body += '<hr class="group-sep">';
        body += group('硕导', masters);
        var head = esc(discipline.discipline || discipline.department || '');
        var note = discipline.discipline ? collegeNote(discipline.department, name) : '';
        if (note) head += ' <span class="note">' + esc(note) + '</span>';
        return '<section class="card"><h2>' + head + '</h2>' + body + '</section>';
      }).join('');

      var links = [
        '<a href="roster/' + encodeURIComponent(yxsh) + '.json">JSON 版本</a>',
      ];
      if (roster.sourceUrl) {
        links.push('<a href="' + esc(roster.sourceUrl) + '" target="_blank" rel="noreferrer noopener">源页面</a>');
      }
      links.push('<a href="roster/' + encodeURIComponent(yxsh) + '.source.html">原始存档</a>');

      root.innerHTML =
        '<nav class="crumbs"><a href="../index.html">导师信息镜像</a> / ' + esc(name) + '</nav>' +
        '<header class="top"><h1>' + esc(name) + '</h1>' +
        '<p class="lede">' + disciplines.length + ' 个学科，' + total + ' 位导师。' + links.join('　') + '</p></header>' +
        cards +
        '<footer class="foot">最近更新 ' + esc(fmtTime(roster.fetchedAt)) + '。非官方镜像，内容以源页面为准。</footer>';
    });
  }

  function renderProfile(key) {
    load('profile/' + key + '.json', function (profile) {
      var name = profile.name || '';
      document.title = name + ' 导师档案';

      var initial = esc(String(name || '?').slice(0, 1));

      var who = [profile.college, profile.discipline].filter(Boolean).map(esc).join('　');

      var rows = '<dt>来源页面</dt><dd><a href="' + esc(profile.sourceUrl || '') +
        '" target="_blank" rel="noreferrer noopener">' + esc(profile.sourceUrl || '') + '</a></dd>' +
        '<dt>抓取时间</dt><dd>' + esc(fmtTime(profile.fetchedAt)) + '</dd>';
      if (profile.updatedAt) {
        rows += '<dt>页面更新日期</dt><dd>' + esc(fmtSourceDate(profile.updatedAt)) + '</dd>';
      }
      rows += '<dt>JSON 版本</dt><dd><a href="profile/' + encodeURIComponent(key) + '.json">' + esc(key) + '.json</a></dd>' +
        '<dt>原始存档</dt><dd><a href="profile/' + encodeURIComponent(key) + '.source.html">' + esc(key) + '.source.html</a></dd>';

      var crumbs = '<nav class="crumbs"><a href="../index.html">导师信息镜像</a>';
      if (profile.yxsh) {
        crumbs += ' / <a href="roster.html?yxsh=' + encodeURIComponent(profile.yxsh) + '">' +
          esc(profile.college || profile.yxsh) + '</a>';
      }
      crumbs += ' / ' + esc(name) + '</nav>';

      var blocks = sectionBlocks(profile.sections);

      root.innerHTML = crumbs +
        '<div class="mentor-head"><div id="mentor-photo">' +
        (profile.photoUrl ? '' : '<div class="initial">' + initial + '</div>') +
        '</div><div>' +
        '<h1>' + esc(name) + '</h1>' +
        '<p class="where">' + who + '</p>' +
        '<p class="where" style="margin-top:6px"><span class="tag' + (profile.doctoral ? ' doc' : '') + '">' +
        (profile.doctoral ? '博导' : '硕导') + '</span></p>' +
        '</div></div>' +
        '<dl class="source">' + rows + '</dl>' +
        (blocks || '<p class="hint" style="margin-top:20px">这份档案没有内容。</p>') +
        '<footer class="foot">非官方镜像，内容以源页面为准。</footer>';

      // 上面的 innerHTML 会重建这个容器，照片要在这个位置之后再挂一次。
      var fresh = document.getElementById('mentor-photo');
      if (fresh && profile.photoUrl) {
        var photo = document.createElement('img');
        photo.alt = name;
        photo.onerror = function () {
          fresh.innerHTML = '<div class="initial">' + initial + '</div>';
        };
        photo.src = 'photo/' + key + '.webp';
        fresh.appendChild(photo);
      }
    });
  }

  if (mode === 'roster') {
    var yxsh = params.get('yxsh') || '';
    if (!/^[0-9A-Za-z]+$/.test(yxsh)) {
      fail('地址缺少 yxsh 参数，正确形式为 roster.html?yxsh=101');
      return;
    }
    renderRoster(yxsh);
  } else if (mode === 'profile') {
    var key = params.get('key') || '';
    if (!/^[0-9a-f]{40}$/.test(key)) {
      fail('地址缺少 key 参数，正确形式为 profile.html?key=<40 位十六进制>');
      return;
    }
    renderProfile(key);
  } else {
    fail('页面配置错误：缺少 data-mode');
  }
})();
`;

function esc(value) {
  return String(value == null ? '' : value).replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[ch]);
}

const pad = (n) => String(n).padStart(2, '0');

function fmtDate(iso) {
  if (!iso) return '未记录';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '未记录';
  return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日`;
}

function fmtTime(iso) {
  const day = fmtDate(iso);
  if (day === '未记录') return day;
  const d = new Date(iso);
  return `${day} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function fmtDuration(startIso, endIso) {
  const start = new Date(startIso).getTime();
  const end = new Date(endIso).getTime();
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return '未记录';
  const seconds = Math.round((end - start) / 1000);
  const minutes = Math.floor(seconds / 60);
  if (minutes < 1) return `${seconds} 秒`;
  if (minutes < 60) return `${minutes} 分钟`;
  return `${Math.floor(minutes / 60)} 小时 ${minutes % 60} 分钟`;
}

function fmtBytes(bytes) {
  if (!Number.isFinite(bytes)) return '未知';
  if (bytes >= 1073741824) return `${(bytes / 1073741824).toFixed(2)} GB`;
  return `${(bytes / 1048576).toFixed(1)} MB`;
}

function page(title, body, cssHref = 'assets/site.css') {
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<link rel="stylesheet" href="${cssHref}">
</head>
<body>
<div class="wrap">
${body}
</div>
</body>
</html>
`;
}

/** 详情页外壳。内容由 assets/detail.js 按地址参数取对应 JSON 渲染。 */
function shellPage({ mode, title, cssHref, scriptHref, placeholder }) {
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<link rel="stylesheet" href="${cssHref}">
</head>
<body data-mode="${mode}">
<div class="wrap" id="root">
<p class="hint" style="padding:28px 0">${esc(placeholder)}</p>
</div>
<noscript><div class="wrap"><p class="hint">这个页面需要 JavaScript。</p></div></noscript>
<script src="${scriptHref}"></script>
</body>
</html>
`;
}

function landingPage({ stats, colleges }) {
  const count = (value) => Number(value || 0).toLocaleString('zh-CN');
  const day = fmtDate(stats.generatedAt);

  const facts = [
    ['数据更新至', day],
    ['学院', count(stats.collegeCount)],
    ['导师', count(stats.supervisorCount)],
    ['档案', count(stats.profileCount)],
  ]
    .map(([label, value]) => `<div><dt>${label}</dt><dd>${esc(value)}</dd></div>`)
    .join('');

  const features = [
    ['全校覆盖', `${count(stats.collegeCount)} 个学院全部收录，按学院与学科分组。`],
    ['原页可对照', '每份档案都保留抓取时的原始页面，可以逐字核对。'],
  ]
    .map(
      ([title, text]) =>
        `<div class="feature"><h3>${esc(title)}</h3><p>${esc(text)}</p></div>`,
    )
    .join('');

  const grid = colleges
    .map((college) => {
      const yxsh = esc(college.yxsh);
      return (
        `<a class="college-card" href="data/roster.html?yxsh=${yxsh}">` +
        `<b>${esc(college.name)}</b>` +
        `<span>${Number(college.disciplines || 0)} 个学科　${Number(
          college.supervisors || 0,
        )} 位导师</span></a>`
      );
    })
    .join('');

  return page(
    '南京理工大学 研究生导师信息',
    `<header class="hero">
  <h1>南京理工大学 研究生导师信息</h1>
  <p>按学院、学科或姓名查找导师的公开资料：指导学科、科研项目、发表论文与获奖情况。</p>
  <div class="actions">
    <a class="btn primary" href="#colleges">浏览全部导师</a>
    <a class="btn ghost" href="browse.html">搜索姓名</a>
  </div>
</header>

<dl class="facts">${facts}</dl>

<section>
  <div class="section-head"><h2>这个站能做什么</h2></div>
  <div class="features">${features}</div>
</section>

<section id="colleges">
  <div class="section-head">
    <h2>按学院浏览</h2>
    <a class="more" href="browse.html">全部 ${count(stats.supervisorCount)} 位导师</a>
  </div>
  <div class="college-grid">${grid}</div>
</section>

<section class="about">
  <div class="section-head"><h2>关于本站</h2></div>
  <p>数据来自南京理工大学研究生院公开的导师介绍页面。本站是非官方镜像，不代替学校发布的信息，办理业务与核对材料请以源页面为准；数据版权归南京理工大学。</p>
</section>

<footer class="foot">
  需要接口与字段说明，见 <a href="api.html">开发接口</a>。<br>
  生成器版本 ${esc(stats.version)}。
</footer>`,
  );
}

function apiPage({ stats }) {
  const count = (value) => Number(value || 0).toLocaleString('zh-CN');
  const noPhoto = Math.max(0, stats.profileCount - stats.photoCount);

  const apiRows = [
    ['总索引', '<a href="data/index.json"><code>data/index.json</code></a>', '<a href="./"><code>/</code></a>', '学院目录与全部导师的扁平索引'],
    ['学院名单', '<code>data/roster/{yxsh}.json</code>', '<code>data/roster.html?yxsh={yxsh}</code>', '一个学院的全部学科与导师'],
    ['导师档案', '<code>data/profile/{key}.json</code>', '<code>data/profile.html?key={key}</code>', '一位导师的完整档案'],
    ['照片', '<code>data/photo/{key}.webp</code>', '无', 'WebP，最长边不超过 720 像素，没有照片时不产出文件'],
    ['原始存档', '<code>{名字}.source.html</code>', '无', '抓取时的原始 HTML，未经解析，用于逐字对照'],
  ]
    .map(
      ([name, json, html, note]) =>
        `<tr><td>${name}</td><td>${json}</td><td>${html}</td><td>${esc(note)}</td></tr>`,
    )
    .join('');

  const table = (head, rows) =>
    `<div class="table-wrap"><table class="grid">
    <thead><tr><th>${head}</th><th>类型</th><th>说明</th></tr></thead>
    <tbody>${rows
      .map(([f, t, n]) => `<tr><td><code>${f}</code></td><td>${t}</td><td>${esc(n)}</td></tr>`)
      .join('')}</tbody>
  </table></div>`;

  const indexFields = table('index.json 字段', [
    ['generatedAt', '字符串', '本次生成时间，ISO 8601，不带时区'],
    ['colleges', '数组', '学院列表，元素字段见下表'],
    ['people', '数组', '全部导师的扁平索引，元素字段见下表'],
  ]);

  const collegeFields = table('colleges 元素', [
    ['yxsh', '字符串', '学院编号，与源页面 query 参数一致'],
    ['name', '字符串', '学院名称'],
    ['disciplines', '数字', '一级学科数量'],
    ['supervisors', '数字', '导师数量'],
    ['url', '字符串', '学院名单的源页面地址'],
  ]);

  const peopleFields = table('people 元素', [
    ['name', '字符串', '姓名，原文保留'],
    ['yxsh', '字符串', '所属学院编号'],
    ['college', '字符串', '所属学院名称'],
    ['discipline', '字符串', '一级学科名称'],
    ['doctoral', '布尔', '是否博导'],
    ['url', '字符串', '档案的源页面地址'],
    ['key', '字符串', '档案键，档案地址的 SHA-1。档案没取到时不存在'],
  ]);

  const rosterFields = table('roster 字段', [
    ['fetchedAt', '字符串', '该学院内容最后一次变化的时间'],
    ['yxsh', '字符串', '学院编号'],
    ['name', '字符串', '学院名称'],
    ['disciplines', '数组', '学科列表，元素字段见下'],
    ['sourceUrl', '字符串', '学院名单的源页面地址'],
    ['disciplines[].department', '字符串', '院系名称'],
    ['disciplines[].discipline', '字符串', '一级学科名称'],
    ['disciplines[].supervisors', '数组', '导师列表，元素字段见下'],
    ['disciplines[].supervisors[].name', '字符串', '姓名'],
    ['disciplines[].supervisors[].doctoral', '布尔', '是否博导'],
    ['disciplines[].supervisors[].url', '字符串', '档案的源页面地址'],
    ['disciplines[].supervisors[].key', '字符串', '档案键。档案没取到时不存在'],
  ]);

  const profileFields = table('profile 字段', [
    ['fetchedAt', '字符串', '该档案内容最后一次变化的时间'],
    ['name', '字符串', '姓名'],
    ['yxsh', '字符串', '所属学院编号'],
    ['college', '字符串', '所属学院名称'],
    ['discipline', '字符串', '一级学科名称'],
    ['doctoral', '布尔', '是否博导'],
    ['sections', '数组', '档案小节，元素含 caption、fields、items'],
    ['fields', '数组', '键值对，元素含 label、value'],
    ['items', '数组', '二维字符串数组，一行一条，段落只有一个元素'],
    ['updatedAt', '字符串', '源页面标注的更新日期，没有该标注时不存在'],
    ['photoUrl', '字符串', '照片的源地址。镜像里的照片是 data/photo/{key}.webp'],
    ['sourceUrl', '字符串', '档案的源页面地址'],
  ]);

  return page(
    '开发接口 南京理工大学 研究生导师信息',
    `<nav class="crumbs"><a href="./">导师信息镜像</a> / 开发接口</nav>

<header class="top">
  <h1>开发接口</h1>
  <p class="lede">全部为静态文件，无鉴权，无限流。详情页只有两个固定的 HTML 外壳，按地址里的参数读取对应 JSON 渲染。</p>
</header>

<section class="card">
  <h2>调用方式</h2>
  <div class="table-wrap"><table class="grid">
    <thead><tr><th>资源</th><th>JSON</th><th>HTML</th><th>说明</th></tr></thead>
    <tbody>${apiRows}</tbody>
  </table></div>
  <pre><code>curl -s https://example.com/data/index.json | head -c 400</code></pre>
</section>

<section class="card">
  <h2>字段说明</h2>
  ${indexFields}
  ${collegeFields}
  ${peopleFields}
  ${rosterFields}
  ${profileFields}
</section>

<section class="card">
  <h2>使用约定</h2>
  <ol class="rules">
    <li><code>generatedAt</code> 是本次生成时间；<code>fetchedAt</code> 是该条内容最后一次变化的时间，内容没变时沿用旧值。</li>
    <li>全部为静态文件，建议客户端缓存 JSON 五分钟。</li>
    <li>详情页需要 HTTP 环境。以 <code>file://</code> 直接打开时浏览器会拦住 JSON 读取，此时应当打开 <code>.source.html</code> 原始存档。</li>
  </ol>
</section>

<section class="card">
  <h2>数据完整度</h2>
  <ul class="plain">
    <li>学院目录 ${Number(stats.catalogColleges)} 个，名单解析成功 ${Number(stats.collegeCount)} 个${
      stats.failedColleges ? `，失败 ${Number(stats.failedColleges)} 个` : ''
    }。</li>
    <li>导师索引 ${count(stats.supervisorCount)} 条，档案 ${count(stats.profileCount)} 份。</li>
    <li>缺地址跳过的档案 ${Number(stats.unmapped)} 份，名单里已不存在的档案 ${Number(stats.orphan)} 份。</li>
    <li>没有照片的档案 ${count(noPhoto)} 份，照片合计 ${fmtBytes(stats.photoBytes)}。</li>
  </ul>
  <p class="note">档案数少于导师数时，差额对应的导师在源页面仍有档案，只是这次没有取到，可用 <code>url</code> 直接打开原页。</p>
</section>

<footer class="foot">
  非官方镜像，数据版权归南京理工大学。<br>
  生成器版本 ${esc(stats.version)}。
</footer>`,
  );
}

/**
 * 写入详情页外壳、样式与渲染脚本，返回写入的绝对路径列表。
 * @param {{siteRoot: string, dataDir: string}} options
 */
function writeShells({ siteRoot, dataDir }) {
  const written = [];

  const write = (file, text) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text, 'utf8');
    written.push(file);
  };

  write(path.join(siteRoot, 'assets', 'site.css'), CSS);
  write(path.join(siteRoot, 'assets', 'detail.js'), DETAIL_JS);

  // 外壳放在 data 下，与它读取的 JSON 同目录，相对路径不用带目录名。
  write(
    path.join(dataDir, 'roster.html'),
    shellPage({
      mode: 'roster',
      title: '学院导师名单',
      cssHref: '../assets/site.css',
      scriptHref: '../assets/detail.js',
      placeholder: '正在读取名单',
    }),
  );
  write(
    path.join(dataDir, 'profile.html'),
    shellPage({
      mode: 'profile',
      title: '导师档案',
      cssHref: '../assets/site.css',
      scriptHref: '../assets/detail.js',
      placeholder: '正在读取档案',
    }),
  );

  // 浏览页是手写文件，站点根不是仓库根时一并带过去，保证首页上的链接可达。
  const repoRoot = path.resolve(__dirname, '..');
  const browse = path.join(repoRoot, 'browse.html');
  if (fs.existsSync(browse) && path.resolve(siteRoot) !== repoRoot) {
    const target = path.join(siteRoot, 'browse.html');
    fs.copyFileSync(browse, target);
    written.push(target);
  }
  return written;
}

/** 写首页与接口页。体积与文件数在调用前已统计好。 */
function writeHome({ siteRoot, index, stats }) {
  const colleges = index.colleges || [];
  const pages = [
    ['index.html', landingPage({ stats, colleges })],
    ['api.html', apiPage({ stats })],
  ];
  const written = [];
  for (const [name, html] of pages) {
    const file = path.join(siteRoot, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, html, 'utf8');
    written.push(file);
  }
  return written;
}

module.exports = { writeShells, writeHome, sanitizeSource, CSS };
