(function () {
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
      return String(value || '').replace(/\s/g, '');
    };
    var dept = norm(department);
    var name = norm(college);
    if (!dept || !name) return '';
    var variants = [name, name.replace(/[（(][^）)]*[）)]/g, '')];
    var rest = dept;
    for (var i = 0; i < variants.length; i += 1) {
      var variant = variants[i];
      if (variant && dept.indexOf(variant) === 0) {
        rest = dept.slice(variant.length).replace(/^[\/／·、,，\s]+/, '');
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
