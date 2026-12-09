'use strict';

// gsmis.njust.edu.cn 两个页面的解析：学院导师名单、单个导师档案。
//
// 两个页面都由服务端渲染成表格，拿到 HTML 就能解析；难点只在拿到 DOM
// （瑞数防护需要真实浏览器内核，由 fetch.js 完成）。
//
// 解析规则全部基于页面结构特征，不依赖任何学院、学科、字段名的字面值：
// - 名单页：三列表格（院系 / 一级学科 / 导师名单），院系与学科用 rowspan 合并，
//   DOM 里只在第一行保留该单元格，所以按行顺序继承；
// - 档案页：标签格用 text-align: center 标记，紧随其后的非居中格是取值；
// - 档案页的内容块：div...divXxx1 是标题，同前缀的 divXxx2 是内容。

const cheerio = require('cheerio');

/** 页面结构解析失败：页面改版，或拿到的其实是拦截页。 */
class ParseError extends Error {}

const DETAIL_LINK_MARKER = 'TutorInfo.aspx';

/** 内容块的标题 div：ctl00_contentParent_divZdxs1，同前缀换成 2 就是内容。 */
const CONTENT_BLOCK_ID = /div([A-Za-z]+)([12])$/;

function clean(raw) {
  return String(raw == null ? '' : raw).replace(/\s+/g, ' ').trim();
}

function resolveHref(base, href) {
  try {
    const url = new URL(String(href).trim(), base);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    return url.toString();
  } catch (error) {
    return null;
  }
}

function tagChildren(node) {
  return (node.children || []).filter((child) => child.type === 'tag');
}

// ---- 名单页 ----

/**
 * 解析学院名单。
 * @param {string} html
 * @param {string} pageUrl 用于把相对链接补成绝对地址
 * @returns {Array<{department: string, discipline: string, supervisors: Array}>}
 */
function parseRoster(html, pageUrl) {
  const $ = cheerio.load(html);
  const table = pickRosterTable($);
  if (!table) throw new ParseError('页面里没有找到导师名单表格');

  const result = [];
  let department = '';

  for (const row of directRows(table)) {
    const cells = cellsOf(row);
    if (!cells.length || isHeaderRow($, cells)) continue;

    let disciplineCell;
    let rosterCell;
    if (cells.length >= 3) {
      const value = clean($(cells[0]).text());
      if (value) department = value;
      disciplineCell = cells[1];
      rosterCell = cells[2];
    } else if (cells.length === 2) {
      disciplineCell = cells[0];
      rosterCell = cells[1];
    } else {
      // 只有一列的行不是数据行（表头、空白行、分隔行）。
      continue;
    }

    const discipline = clean($(disciplineCell).text());
    if (!discipline) continue;

    const supervisors = collectSupervisors($, rosterCell, pageUrl);
    if (!supervisors.length) continue;

    if (!mergeInto(result, department, discipline, supervisors)) {
      result.push({ department, discipline, supervisors });
    }
  }

  if (!result.length) throw new ParseError('名单表格里没有解析到导师');
  return result;
}

/** 表格的直属单元格。th 只在表头出现，一并收进来由 isHeaderRow 排除。 */
function cellsOf(row) {
  return tagChildren(row).filter((cell) => cell.name === 'td' || cell.name === 'th');
}

/** 表头行：含列标题文字，或整行都是 th。 */
function isHeaderRow($, cells) {
  let allHeaderCells = true;
  for (const cell of cells) {
    if (cell.name !== 'th') allHeaderCells = false;
    const text = clean($(cell).text());
    if (text.includes('导师名单') || text.includes('一级学科')) return true;
  }
  return allHeaderCells;
}

/** 只取属于这张表自己的 tr，不深入嵌套表格。 */
function directRows(table) {
  const rows = [];
  for (const section of tagChildren(table)) {
    if (section.name === 'tr') {
      rows.push(section);
      continue;
    }
    if (section.name !== 'tbody' && section.name !== 'thead') continue;
    for (const row of tagChildren(section)) {
      if (row.name === 'tr') rows.push(row);
    }
  }
  return rows;
}

/** 在页面里挑出名单表：包含导师详情链接最多的那张。 */
function pickRosterTable($) {
  let best = null;
  let bestCount = 0;
  $('table').each((index, table) => {
    let count = 0;
    $(table)
      .find('a[href]')
      .each((i, anchor) => {
        if (String($(anchor).attr('href') || '').includes(DETAIL_LINK_MARKER)) count += 1;
      });
    if (count > bestCount) {
      bestCount = count;
      best = table;
    }
  });
  return best;
}

/**
 * 收集一个单元格里的导师。
 *
 * 单元格文本形如「博导：<a>甲</a> <a>乙</a> 硕导：<a>丙</a>」，因此按文档顺序
 * 遍历节点，遇到「博导 / 硕导」文本就切换归属，遇到链接就记一个人。
 */
function collectSupervisors($, cell, pageUrl) {
  const refs = [];
  let doctoral = false;

  const visit = (node) => {
    if (!node) return;
    if (node.type === 'text') {
      const text = node.data || '';
      if (text.includes('硕导')) doctoral = false;
      else if (text.includes('博导')) doctoral = true;
      return;
    }
    if (node.type !== 'tag') return;

    if (node.name === 'a') {
      const href = (node.attribs || {}).href;
      const name = clean($(node).text());
      if (href && name) {
        const url = resolveHref(pageUrl, href);
        if (url) refs.push({ name, url, doctoral });
      }
      return;
    }
    for (const child of node.children || []) visit(child);
  };

  visit(cell);
  return refs;
}

/** 同一学科可能被拆成多行（博导一行、硕导一行），合并到同一条记录里。 */
function mergeInto(target, department, discipline, supervisors) {
  for (let i = 0; i < target.length; i += 1) {
    const existing = target[i];
    if (existing.discipline !== discipline || existing.department !== department) continue;
    const merged = existing.supervisors.slice();
    for (const ref of supervisors) {
      if (!merged.some((item) => item.url === ref.url)) merged.push(ref);
    }
    target[i] = { department, discipline, supervisors: merged };
    return true;
  }
  return false;
}

// ---- 档案页 ----

/**
 * 解析导师档案。
 * @param {string} html
 * @param {string} pageUrl 用于把照片等相对地址补成绝对地址
 * @returns {{name: string, sections: Array, photoUrl: string|null}}
 */
function parseProfile(html, pageUrl) {
  const $ = cheerio.load(html);
  const sections = [];

  // 内容块靠 id 前后配对，先把全部带 id 的 div 收成表，避免每块都扫一遍 DOM。
  const divsById = new Map();
  $('div[id]').each((index, element) => {
    divsById.set(element.attribs.id, element);
  });

  // 已被内容块消费的元素。标题里的加粗 span、内容块里的表格都要跳过，
  // 否则同一份内容会被键值表那条路径再解析一遍。
  const consumed = new Set();

  // 按文档顺序遍历：记住最近一个加粗小标题，遇到叶子表格就收一组键值。
  let caption = null;
  for (const element of $('*').toArray()) {
    if (consumed.has(element)) continue;
    const name = element.name;

    if (name === 'div') {
      const block = contentBlock($, element, divsById);
      if (!block) continue;
      consumed.add(element);
      consumed.add(block.body);
      $(block.body)
        .find('*')
        .each((index, child) => consumed.add(child));
      // 一个内容块可能对应多个小节：指导学科的主修、辅修各占一张表。
      for (const section of block.sections) sections.push(section);
      // 内容块自带标题，不留给后面的表格当小节名。
      caption = null;
      continue;
    }

    if (name === 'table') {
      if (containsTable($, element)) continue;
      const fields = collectFields($, element);
      if (!fields.length) continue;
      sections.push({ caption: caption || '', fields, items: [] });
      caption = null;
      continue;
    }

    if (name === 'span' && isBold(element)) {
      const text = clean($(element).text());
      // 标题通常很短（学科、工作经历之类），过长的加粗文本不是标题。
      if (text && text.length <= 12) caption = text;
    }
  }

  if (!sections.length) throw new ParseError('档案页里没有解析到字段');

  return {
    name: pickName(sections),
    sections,
    photoUrl: pickPhotoUrl($, pageUrl),
    updatedAt: pickUpdatedAt($),
  };
}

/**
 * 页面右上角标注的「更新日期：2023年5月17日」。
 *
 * 这段文字在表格和内容块之外，遍历结构拿不到，只能按文本匹配。没有标注的
 * 档案返回 null，不产出该字段。
 */
function pickUpdatedAt($) {
  const text = $('body').text();
  const match = /更新日期[：:]\s*([0-9]{4}\s*年\s*[0-9]{1,2}\s*月\s*[0-9]{1,2}\s*日)/.exec(text);
  if (!match) return null;
  return match[1].replace(/\s+/g, '');
}

/** 表格是否是叶子表格（不再嵌套表格）。只解析叶子表格，避免布局表格重复。 */
function containsTable($, table) {
  return $(table).find('table').length > 0;
}

/**
 * 把一行里交错的标签格与取值格配对。
 * 标签格的特征是 text-align: center，取值格是左对齐或未指定对齐方式。
 */
function collectFields($, table) {
  const fields = [];
  for (const row of $(table).find('tr').toArray()) {
    let label = null;
    for (const child of tagChildren(row)) {
      if (child.name !== 'td' && child.name !== 'th') continue;

      const text = clean($(child).text());
      const style = String((child.attribs || {}).style || '').replace(/ /g, '');
      const centered = style.includes('text-align:center');

      if (centered) {
        if (text) label = text;
        continue;
      }
      if (label === null) continue;
      if (!text) {
        label = null;
        continue;
      }
      fields.push({ label, value: text });
      label = null;
    }
  }
  return fields;
}

function isBold(element) {
  const style = String((element.attribs || {}).style || '').replace(/ /g, '');
  return style.includes('font-weight:bold') || style.includes('font-weight:700');
}

/**
 * 判断一个 div 是不是内容块的标题，是则连同内容一起解出来。
 * 标题与内容用同一前缀的 id 配对（…divKyxm1 配 …divKyxm2），不靠兄弟位置。
 */
function contentBlock($, element, divsById) {
  const id = (element.attribs || {}).id;
  if (!id) return null;
  const match = CONTENT_BLOCK_ID.exec(id);
  if (!match || match[2] !== '1') return null;

  const body = divsById.get(id.slice(0, -1) + '2');
  if (!body) return null;

  return { body, sections: parseContentBlock($, blockTitle($, element), body) };
}

/** 内容块的标题：标题 div 里的加粗 span。取不到时退回整段文本。 */
function blockTitle($, div) {
  for (const span of $(div).find('span').toArray()) {
    if (!isBold(span)) continue;
    const text = clean($(span).text());
    if (text) return text;
  }
  return clean($(div).text());
}

/**
 * 内容块里的内容。内容为空时返回空数组，调用方不产出空小节。
 *
 * 「指导学科」这类块的表格本身就是标签格加取值格，和基本情况那张表同构，
 * 按字段收，一张表一个小节；其余块是自由内容（段落、论文列表），按行收成一节。
 * 判断依据是标签格在不在，不看块名。
 */
function parseContentBlock($, title, body) {
  const sections = [];
  for (const table of $(body).find('table').toArray()) {
    if (containsTable($, table)) continue;
    if (!isFieldTable($, table)) continue;
    const fields = collectFields($, table);
    if (fields.length < 2) continue;
    // 字段名是短的中文短语；序号、年份这类纯数字说明这是数据表。
    if (fields.some((field) => !isFieldLabel(field.label))) continue;
    sections.push({ caption: title, fields, items: [] });
  }
  if (sections.length) return sections;

  const items = collectItems($, body);
  if (!items.length) return [];
  return [{ caption: title, fields: [], items }];
}

/**
 * 判断一张表是不是「标签格 + 取值格」的键值表。
 * 首行是表头的表是数据表；没有表头、但有居中标签格的才是键值表。
 */
function isFieldTable($, table) {
  if (hasHeaderRow($, table)) return false;
  for (const row of directRows(table)) {
    for (const cell of cellsOf(row)) {
      const style = String((cell.attribs || {}).style || '').replace(/ /g, '');
      if (style.includes('text-align:center')) return true;
    }
  }
  return false;
}

/** 首行是否是表头：整行都是 th，或每个单元格里都有加粗文字。 */
function hasHeaderRow($, table) {
  const rows = directRows(table);
  if (!rows.length) return false;
  const cells = cellsOf(rows[0]);
  if (cells.length < 2) return false;
  for (const cell of cells) {
    if (cell.name === 'th') continue;
    const bold = $(cell).find('strong, b').first();
    if (bold.length && clean(bold.text())) continue;
    return false;
  }
  return true;
}

/** 字段名是否像字段名：不超过十二个字，并且含汉字或以字母开头。 */
function isFieldLabel(label) {
  if (!label || label.length > 12) return false;
  if (/[\u4e00-\u9fa5]/.test(label)) return true;
  return /^[A-Za-z]/.test(label);
}

/** 把一个内容块拆成按出现顺序排列的条目：表格一行一条，段落一段一条。 */
function collectItems($, body) {
  const items = [];

  const addText = (text) => {
    if (text) items.push([text]);
  };

  const visit = (node) => {
    if (!node) return;
    if (node.type === 'text') {
      addText(clean(node.data));
      return;
    }
    if (node.type !== 'tag') return;

    const name = node.name;
    if (name === 'table') {
      for (const row of directRows(node)) {
        const cells = [];
        for (const cell of cellsOf(row)) {
          for (const line of textWithBreaks($, cell).split('\n')) {
            if (line) cells.push(line);
          }
        }
        if (cells.length) items.push(cells);
      }
      return;
    }
    if (name === 'p' || name === 'li') {
      addText(textWithBreaks($, node));
      return;
    }
    if (name === 'img' || name === 'script' || name === 'style') return;

    // 没有块级子元素的容器（页面里大量 <div>一段话</div>）当作一段文字。
    const hasBlock = tagChildren(node).some((child) =>
      ['table', 'p', 'li', 'div'].includes(child.name),
    );
    if (!hasBlock) {
      addText(textWithBreaks($, node));
      return;
    }
    for (const child of node.children || []) visit(child);
  };

  for (const child of body.children || []) visit(child);
  return items;
}

/** 取文本，<br> 位置换成换行。块内偶尔用一个 p 加 br 排多行。 */
function textWithBreaks($, element) {
  let buffer = '';

  const visit = (node) => {
    if (!node) return;
    if (node.type === 'text') {
      buffer += node.data || '';
      return;
    }
    if (node.type !== 'tag') return;
    if (node.name === 'br') {
      buffer += '\n';
      return;
    }
    for (const child of node.children || []) visit(child);
  };

  for (const child of element.children || []) visit(child);

  return buffer
    .split('\n')
    .map((line) => clean(line))
    .filter((line) => line)
    .join('\n');
}

/**
 * 档案照片：<img id="...imgPhoto" src="../public/GetPhotoFile.aspx?file=...">。
 * 没有照片的档案同样保留这个 img，src 指向 noimage.gif，必须按「没有照片」处理。
 */
function pickPhotoUrl($, pageUrl) {
  let found = null;
  $('img[src]').each((index, image) => {
    if (found) return;
    const src = String((image.attribs || {}).src || '').trim();
    if (!src || src.startsWith('data:')) return;
    const lower = src.toLowerCase();
    if (lower.includes('noimage')) return;
    const id = String((image.attribs || {}).id || '').toLowerCase();
    if (!lower.includes('photofile') && !id.includes('photo')) return;
    found = resolveHref(pageUrl, src);
  });
  return found;
}

/** 姓名取第一组键值里标签为「姓名」的项；识别不出时返回空串。 */
function pickName(sections) {
  for (const section of sections) {
    for (const field of section.fields || []) {
      if (String(field.label).replace(/ /g, '') === '姓名') return field.value;
    }
  }
  return '';
}

module.exports = { parseRoster, parseProfile, ParseError };
