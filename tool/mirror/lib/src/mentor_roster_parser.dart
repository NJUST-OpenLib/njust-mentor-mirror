import 'package:html/dom.dart' as dom;
import 'package:html/parser.dart' as html_parser;

import 'mentor_roster.dart';

/// 页面结构解析失败。页面改版、或拿到的其实是拦截页时抛出。
class MentorParseException implements Exception {
  const MentorParseException(this.message);

  final String message;

  @override
  String toString() => message;
}

/// 解析 `gsmis.njust.edu.cn` 的导师名单与导师档案。
///
/// 两个页面都由服务端渲染成表格，DOM 直接可解析；难点只在**拿到 DOM**
/// （瑞数防护需要真实浏览器内核，在发布阶段由 `tool/mentor_mirror/fetch.js` 完成）。
///
/// 解析规则全部基于页面结构特征，不依赖任何学院、学科、字段名的字面值：
/// - 名单页：三列表格（院系 / 一级学科 / 导师名单），院系与学科用 `rowspan`
///   合并，浏览器 DOM 里只在第一行保留该单元格，所以按行顺序继承；
/// - 档案页：标签格通过 `text-align: center` 标记，紧随其后的非居中格是取值；
/// - 档案页的内容块：`div…divXxx1` 是标题，同前缀的 `divXxx2` 是内容，内容里
///   可能是段落，也可能是表格。
class MentorRosterService {
  const MentorRosterService();

  /// 名单页里识别「这是名单表」的依据：详情链接的路径片段。
  static const String _detailLinkMarker = 'TutorInfo.aspx';

  /// 内容块的标题 div：`ctl00_contentParent_divZdxs1`。同前缀换成 `2` 就是内容。
  ///
  /// 只认「字母 + 1 或 2 结尾」的 id，页面上的布局 div 没有这个形状。
  static final RegExp _contentBlockId = RegExp(r'div([A-Za-z]+)([12])$');

  /// 档案页里照片的选择器。取 DOM 与解析两边都用它，避免判定口径不一致：
  /// 照片是 `img[id$=imgPhoto]`，`src` 指向图片服务；页面上其余的 `co_01.gif`
  /// 是一像素装饰图，用 `src` 特征排除。
  static const String photoSelector =
      'img[id*="Photo"], img[src*="GetPhotoFile"]';


  /// 解析学院名单。
  ///
  /// [pageUrl] 用于把相对链接补成绝对地址。解析不到任何学科时抛
  /// [MentorParseException]，由页面显示可重试的错误。
  List<MentorDiscipline> parseRoster(String html, {required Uri pageUrl}) {
    final document = html_parser.parse(html);
    final table = _pickRosterTable(document);
    if (table == null) {
      throw const MentorParseException('页面里没有找到导师名单表格');
    }

    final result = <MentorDiscipline>[];
    // 院系与学科用 rowspan 合并，浏览器 DOM 里只在第一行保留该单元格，
    // 后续行拿不到，所以要按行继承。
    var department = '';

    for (final row in _directRows(table)) {
      final cells = _cellsOf(row);
      if (cells.isEmpty || _isHeaderRow(cells)) continue;

      dom.Element? disciplineCell;
      dom.Element? rosterCell;
      if (cells.length >= 3) {
        final value = _clean(cells[0].text);
        if (value.isNotEmpty) department = value;
        disciplineCell = cells[1];
        rosterCell = cells[2];
      } else if (cells.length == 2) {
        disciplineCell = cells[0];
        rosterCell = cells[1];
      } else {
        // 只有一列的行不是数据行（表头、空白行、分隔行）。
        continue;
      }

      final discipline = _clean(disciplineCell.text);
      if (discipline.isEmpty) continue;

      final supervisors = _collectSupervisors(rosterCell, pageUrl);
      if (supervisors.isEmpty) continue;

      if (!_mergeInto(result, department, discipline, supervisors)) {
        result.add(
          MentorDiscipline(
            department: department,
            discipline: discipline,
            supervisors: supervisors,
          ),
        );
      }
    }

    if (result.isEmpty) {
      throw const MentorParseException('名单表格里没有解析到导师');
    }
    return result;
  }

  /// 解析导师档案。解析不到任何内容时抛 [MentorParseException]。
  ///
  /// [pageUrl] 用于把照片等相对地址补成绝对地址；[fetchedAt] 由调用方给出
  /// （抓取的时刻），解析本身不读时钟。
  MentorProfile parseProfile(
    String html, {
    required Uri pageUrl,
    required DateTime fetchedAt,
  }) {
    final document = html_parser.parse(html);
    final sections = <MentorProfileSection>[];

    // 内容块靠 id 前后配对，先把全部带 id 的 div 收成表，避免每块都扫一遍 DOM。
    final divsById = <String, dom.Element>{};
    for (final element in document.querySelectorAll('div[id]')) {
      final id = element.attributes['id'];
      if (id != null) divsById[id] = element;
    }

    // 已被内容块消费的元素。标题里的加粗 span、内容块里的表格都要跳过，
    // 否则同一份内容会被键值表那条路径再解析一遍。
    final consumed = <dom.Element>{};

    // 按文档顺序遍历：记住最近一个加粗小标题，遇到叶子表格就收一组键值。
    String? caption;
    for (final element in document.querySelectorAll('*')) {
      if (consumed.contains(element)) continue;
      final name = element.localName;

      if (name == 'div') {
        final block = _contentBlock(element, divsById);
        if (block == null) continue;
        consumed.add(element);
        consumed.add(block.body);
        consumed.addAll(block.body.querySelectorAll('*'));
        // 一个内容块可能对应多个小节：指导学科的主修、辅修各占一张表。
        sections.addAll(block.sections);
        // 内容块自带标题，不留给后面的表格当小节名。
        caption = null;
        continue;
      }

      if (name == 'table') {
        if (_containsTable(element)) continue;
        final fields = _collectFields(element);
        if (fields.isEmpty) continue;
        sections.add(
          MentorProfileSection(caption: caption ?? '', fields: fields),
        );
        caption = null;
        continue;
      }
      if (name == 'span' && _isBold(element)) {
        final text = _clean(element.text);
        // 标题通常很短（学科、工作经历之类），过长的加粗文本不是标题。
        if (text.isNotEmpty && text.length <= 12) caption = text;
      }
    }

    if (sections.isEmpty) {
      throw const MentorParseException('档案页里没有解析到字段');
    }

    return MentorProfile(
      name: _pickName(sections),
      sections: sections,
      fetchedAt: fetchedAt,
      photoUrl: _pickPhotoUrl(document, pageUrl),
    );
  }

  /// 表格的直属单元格。`th` 只在表头出现，一并收进来由 [_isHeaderRow] 排除。
  List<dom.Element> _cellsOf(dom.Element row) => [
    for (final child in row.children)
      if (child.localName == 'td' || child.localName == 'th') child,
  ];

  /// 表头行：含列标题文字，或整行都是 `th`。
  bool _isHeaderRow(List<dom.Element> cells) {
    var allHeaderCells = true;
    for (final cell in cells) {
      if (cell.localName != 'th') allHeaderCells = false;
      final text = _clean(cell.text);
      if (text.contains('导师名单') || text.contains('一级学科')) return true;
    }
    return allHeaderCells;
  }

  /// 只取属于这张表自己的 `<tr>`，不深入嵌套表格。
  List<dom.Element> _directRows(dom.Element table) {
    final rows = <dom.Element>[];
    for (final section in table.children) {
      if (section.localName == 'tr') {
        rows.add(section);
        continue;
      }
      if (section.localName != 'tbody' && section.localName != 'thead') {
        continue;
      }
      for (final row in section.children) {
        if (row.localName == 'tr') rows.add(row);
      }
    }
    return rows;
  }

  /// 在页面里挑出名单表：包含导师详情链接最多的那张。
  dom.Element? _pickRosterTable(dom.Document document) {
    dom.Element? best;
    var bestCount = 0;
    for (final table in document.querySelectorAll('table')) {
      var count = 0;
      for (final anchor in table.querySelectorAll('a[href]')) {
        if ((anchor.attributes['href'] ?? '').contains(_detailLinkMarker)) {
          count++;
        }
      }
      if (count > bestCount) {
        bestCount = count;
        best = table;
      }
    }
    return best;
  }

  /// 收集一个单元格里的导师。
  ///
  /// 单元格文本形如「博导：<a>甲</a> <a>乙</a> 硕导：<a>丙</a>」，因此按文档
  /// 顺序遍历节点，遇到「博导 / 硕导」文本就切换归属，遇到链接就记一个人。
  List<MentorRef> _collectSupervisors(dom.Element cell, Uri pageUrl) {
    final refs = <MentorRef>[];
    bool? isDoctoral;

    void visit(dom.Node node) {
      if (node is dom.Text) {
        final text = node.text;
        if (text.contains('硕导')) {
          isDoctoral = false;
        } else if (text.contains('博导')) {
          isDoctoral = true;
        }
        return;
      }
      if (node is dom.Element) {
        if (node.localName == 'a') {
          final href = node.attributes['href'];
          final name = _clean(node.text);
          if (href != null && name.isNotEmpty) {
            final url = _resolve(pageUrl, href);
            if (url != null) {
              refs.add(
                MentorRef(
                  name: name,
                  url: url,
                  isDoctoral: isDoctoral ?? false,
                ),
              );
            }
          }
          return;
        }
        for (final child in node.nodes) {
          visit(child);
        }
      }
    }

    visit(cell);
    return refs;
  }

  /// 同一学科可能被拆成多行（博导一行、硕导一行），合并到同一条记录里。
  bool _mergeInto(
    List<MentorDiscipline> target,
    String department,
    String discipline,
    List<MentorRef> supervisors,
  ) {
    for (final existing in target) {
      if (existing.discipline != discipline ||
          existing.department != department) {
        continue;
      }
      final merged = [...existing.supervisors];
      for (final ref in supervisors) {
        if (!merged.any((item) => item.url == ref.url)) merged.add(ref);
      }
      target[target.indexOf(existing)] = MentorDiscipline(
        department: department,
        discipline: discipline,
        supervisors: merged,
      );
      return true;
    }
    return false;
  }

  /// 表格是否是叶子表格（不再嵌套表格）。只解析叶子表格，避免布局表格重复。
  bool _containsTable(dom.Element table) {
    for (final child in table.querySelectorAll('table')) {
      if (!identical(child, table)) return true;
    }
    return false;
  }

  /// 把一行里交错的标签格与取值格配对。
  ///
  /// 标签格的特征是 `text-align: center`，取值格是左对齐或未指定对齐方式。
  List<MentorProfileField> _collectFields(dom.Element table) {
    final fields = <MentorProfileField>[];
    for (final row in table.querySelectorAll('tr')) {
      String? label;
      for (final child in row.children) {
        final tag = child.localName;
        if (tag != 'td' && tag != 'th') continue;

        final text = _clean(child.text);
        final style = (child.attributes['style'] ?? '').replaceAll(' ', '');
        final centered = style.contains('text-align:center');

        if (centered) {
          if (text.isNotEmpty) label = text;
          continue;
        }
        if (label == null) continue;
        if (text.isEmpty) {
          label = null;
          continue;
        }
        fields.add(MentorProfileField(label: label, value: text));
        label = null;
      }
    }
    return fields;
  }

  bool _isBold(dom.Element element) {
    final style = (element.attributes['style'] ?? '').replaceAll(' ', '');
    return style.contains('font-weight:bold') ||
        style.contains('font-weight:700');
  }

  /// 判断一个 div 是不是内容块的标题，是则连同内容一起解出来。
  ///
  /// 标题与内容用同一前缀的 id 配对（`…divKyxm1` 配 `…divKyxm2`），不靠兄弟
  /// 位置，页面里插入节点也不会错位。配不到内容时返回 null，交给通用路径处理。
  _ContentBlock? _contentBlock(
    dom.Element element,
    Map<String, dom.Element> divsById,
  ) {
    final id = element.attributes['id'];
    if (id == null) return null;
    final match = _contentBlockId.firstMatch(id);
    if (match == null || match.group(2) != '1') return null;

    final body = divsById['${id.substring(0, id.length - 1)}2'];
    if (body == null) return null;

    return _ContentBlock(
      body: body,
      sections: _parseContentBlock(_blockTitle(element), body),
    );
  }

  /// 内容块的标题：标题 div 里的加粗 span。取不到时退回整段文本。
  String _blockTitle(dom.Element div) {
    for (final span in div.querySelectorAll('span')) {
      if (!_isBold(span)) continue;
      final text = _clean(span.text);
      if (text.isNotEmpty) return text;
    }
    return _clean(div.text);
  }

  /// 内容块里的内容。内容为空时返回空列表，调用方不产出空小节。
  ///
  /// 「指导学科」这类块的表格本身就是标签格 + 取值格（学科专业、招生类别、
  /// 所在学院、研究方向），和基本情况那张表同构，按字段收，一张表一个小节；
  /// 其余块是自由内容（段落、论文列表），按行收成一节。判断依据是标签格在不在，
  /// 不看块名。
  List<MentorProfileSection> _parseContentBlock(
    String title,
    dom.Element body,
  ) {
    final sections = <MentorProfileSection>[];
    for (final table in body.querySelectorAll('table')) {
      if (_containsTable(table)) continue;
      if (!_isFieldTable(table)) continue;
      final fields = _collectFields(table);
      if (fields.length < 2) continue;
      // 字段名是短的中文短语；序号、年份这类纯数字说明这是数据表。
      if (fields.any((field) => !_isFieldLabel(field.label))) continue;
      sections.add(MentorProfileSection(caption: title, fields: fields));
    }
    if (sections.isNotEmpty) return sections;

    final items = _collectItems(body);
    if (items.isEmpty) return const [];
    return [MentorProfileSection(caption: title, items: items)];
  }

  /// 判断一张表是不是「标签格 + 取值格」的键值表。
  ///
  /// 只看有没有居中单元格不够：论文、科研创新这类表格每行是「序号 + 正文」，
  /// 序号那一列也居中，按标签配取值会把它压成键值对，正文里的多列全丢。
  /// 判定分两步：首行是表头的表是数据表；没有表头、但有居中标签格的才是键值表。
  bool _isFieldTable(dom.Element table) {
    if (_hasHeaderRow(table)) return false;
    for (final row in _directRows(table)) {
      for (final cell in _cellsOf(row)) {
        final style = (cell.attributes['style'] ?? '').replaceAll(' ', '');
        if (style.contains('text-align:center')) return true;
      }
    }
    return false;
  }

  /// 首行是否是表头：整行都是 `th`，或每个单元格里都有加粗文字。
  ///
  /// 数据表（论文、专利、专著）都带表头，键值表（基本情况、指导学科）没有。
  bool _hasHeaderRow(dom.Element table) {
    final rows = _directRows(table);
    if (rows.isEmpty) return false;
    final cells = _cellsOf(rows.first);
    if (cells.length < 2) return false;
    for (final cell in cells) {
      if (cell.localName == 'th') continue;
      final bold = cell.querySelector('strong, b');
      if (bold != null && _clean(bold.text).isNotEmpty) continue;
      return false;
    }
    return true;
  }

  /// 字段名是否像字段名：不超过十二个字，并且含汉字或以字母开头。
  ///
  /// 用来把「序号 1」「年份 2014」这类被当成标签格的数字排除掉。
  bool _isFieldLabel(String label) {
    if (label.isEmpty || label.length > 12) return false;
    if (RegExp(r'[\u4e00-\u9fa5]').hasMatch(label)) return true;
    return RegExp(r'^[A-Za-z]').hasMatch(label);
  }

  /// 把一个内容块拆成按出现顺序排列的条目：表格一行一条，段落一段一条。
  List<MentorProfileItem> _collectItems(dom.Element body) {
    final items = <MentorProfileItem>[];

    void addText(String text) {
      if (text.isEmpty) return;
      items.add(MentorProfileItem(cells: [text]));
    }

    void visit(dom.Node node) {
      if (node is dom.Text) {
        addText(_clean(node.text));
        return;
      }
      if (node is! dom.Element) return;

      final name = node.localName;
      if (name == 'table') {
        for (final row in _directRows(node)) {
          final cells = <String>[];
          for (final cell in _cellsOf(row)) {
            for (final line in _textWithBreaks(cell).split('\n')) {
              if (line.isNotEmpty) cells.add(line);
            }
          }
          if (cells.isNotEmpty) items.add(MentorProfileItem(cells: cells));
        }
        return;
      }
      if (name == 'p' || name == 'li') {
        addText(_textWithBreaks(node));
        return;
      }
      if (name == 'img' || name == 'script' || name == 'style') return;

      // 没有块级子元素的容器（页面里大量 `<div>一段话</div>`）当作一段文字。
      final hasBlock = node.children.any(
        (child) => const {'table', 'p', 'li', 'div'}.contains(child.localName),
      );
      if (!hasBlock) {
        addText(_textWithBreaks(node));
        return;
      }
      for (final child in node.nodes) {
        visit(child);
      }
    }

    for (final child in body.nodes) {
      visit(child);
    }
    return items;
  }

  /// 取文本，`<br>` 位置换成换行。块内偶尔用一个 `<p>` 加 `<br>` 排多行，
  /// 直接取 `text` 会把两行粘成一行。
  String _textWithBreaks(dom.Element element) {
    final buffer = StringBuffer();

    void visit(dom.Node node) {
      if (node is dom.Text) {
        buffer.write(node.text);
        return;
      }
      if (node is! dom.Element) return;
      if (node.localName == 'br') {
        buffer.write('\n');
        return;
      }
      for (final child in node.nodes) {
        visit(child);
      }
    }

    for (final child in element.nodes) {
      visit(child);
    }

    final lines = <String>[];
    for (final line in buffer.toString().split('\n')) {
      final text = _clean(line);
      if (text.isNotEmpty) lines.add(text);
    }
    return lines.join('\n');
  }

  /// 档案照片：`<img id="...imgPhoto" src="../public/GetPhotoFile.aspx?file=...">`。
  ///
  /// 判定只看结构特征（`src` 指向图片服务，或 `id` 含 photo），不写死文件名；
  /// 页面上还有一排 `co_01.gif` 这类装饰图，靠这个特征把它们排除掉。没有照片的
  /// 档案同样保留这个 `img`，`src` 指向 `images/noimage.gif`，必须按「没有照片」
  /// 处理，否则界面会显示一个「暂无照片」的占位图。
  String? _pickPhotoUrl(dom.Document document, Uri pageUrl) {
    for (final image in document.querySelectorAll('img[src]')) {
      final src = (image.attributes['src'] ?? '').trim();
      if (src.isEmpty || src.startsWith('data:')) continue;
      final lower = src.toLowerCase();
      if (lower.contains('noimage')) continue;
      final id = (image.attributes['id'] ?? '').toLowerCase();
      final looksLikePhoto =
          lower.contains('photofile') || id.contains('photo');
      if (!looksLikePhoto) continue;
      final url = _resolve(pageUrl, src);
      if (url != null) return url;
    }
    return null;
  }

  /// 姓名取第一组键值里标签为「姓名」的项；识别不出时返回空串。
  String _pickName(List<MentorProfileSection> sections) {
    for (final section in sections) {
      for (final field in section.fields) {
        if (field.label.replaceAll(' ', '') == '姓名') return field.value;
      }
    }
    return '';
  }

  static String _clean(String raw) =>
      raw.replaceAll(RegExp(r'\s+'), ' ').trim();

  static String? _resolve(Uri base, String href) {
    try {
      final uri = base.resolve(href.trim());
      if (uri.scheme != 'http' && uri.scheme != 'https') return null;
      return uri.toString();
    } on FormatException {
      return null;
    }
  }
}

/// 一个内容块：标题 div 配上的内容 div，以及解出来的小节。
class _ContentBlock {
  const _ContentBlock({required this.body, required this.sections});

  /// 内容 div。它整棵子树都被这个块消费掉，不再参与键值表解析。
  final dom.Element body;

  /// 解出来的小节；内容为空时是空列表，此时只消费元素、不产出小节。
  final List<MentorProfileSection> sections;
}
