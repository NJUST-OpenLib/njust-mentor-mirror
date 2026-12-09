'use strict';

// gs.njust.edu.cn 导师介绍页的解析：学院目录。
//
// 页面是学校统一的 WebPlus CMS 输出，排版杂乱，但结构只有一个特征可用：
// 指向 DsDir_View.aspx 的链接，链接文字即学院名称。序号、表头、页脚导航全部忽略。
//
// 学院清单不在代码里维护：学院会合并、改名、新增，写死一定过期。

const cheerio = require('cheerio');

const LIST_URL = 'https://gs.njust.edu.cn/dsjs/list.htm';
const COLLEGE_LINK_MARKER = 'DsDir_View.aspx';

function clean(raw) {
  return String(raw == null ? '' : raw).replace(/\s+/g, ' ').trim();
}

function resolveHref(base, href) {
  try {
    const url = new URL(String(href).trim(), base);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    // 与 Dart 版一致：http 一律升级为 https，页面里两种写法混用。
    if (url.protocol === 'http:') url.protocol = 'https:';
    return url.toString();
  } catch (error) {
    return null;
  }
}

/**
 * 从导师介绍页抽出学院目录。解析失败返回空数组，由调用方决定兜底方式。
 * @param {string} html
 * @returns {Array<{name: string, url: string}>}
 */
function parseDirectory(html) {
  const $ = cheerio.load(html);
  const seen = new Set();
  const colleges = [];

  $('a[href]').each((index, anchor) => {
    const href = $(anchor).attr('href');
    if (!href || !href.includes(COLLEGE_LINK_MARKER)) return;

    const name = clean($(anchor).text());
    if (!name) return;

    const url = resolveHref(LIST_URL, href);
    if (!url || seen.has(url)) return;

    seen.add(url);
    colleges.push({ name, url });
  });

  return colleges;
}

module.exports = { parseDirectory, LIST_URL };
