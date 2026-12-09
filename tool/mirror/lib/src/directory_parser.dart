import 'package:html/parser.dart' as html_parser;

import 'mentor_directory.dart';

/// 研究生院「导师介绍」页面的解析。
///
/// 页面是学校统一的 WebPlus CMS 输出，结构稳定但排版杂乱（两列学院、单元格
/// 里再套 `span`），所以解析只认一件事：**指向 `DsDir_View.aspx` 的链接**，
/// 链接文字即学院名称。序号、表头、页脚导航全部忽略。
///
/// 抓取在 `fetch.js` 里完成，这里只解析已落盘的 HTML，不发起任何网络请求。
class DirectoryParser {
  const DirectoryParser();

  /// 导师介绍页。学院清单的唯一来源。
  static const String listUrl = 'https://gs.njust.edu.cn/dsjs/list.htm';

  /// 识别学院链接的唯一依据。写死在代码里的只是这个路径特征，不是学院名单。
  static const String _collegeLinkMarker = 'DsDir_View.aspx';

  /// 从列表页 HTML 中抽出学院目录。解析失败返回空列表，由调用方决定如何兜底。
  List<MentorCollege> parse(String html) {
    final document = html_parser.parse(html);
    final base = Uri.parse(listUrl);
    final seen = <String>{};
    final colleges = <MentorCollege>[];

    for (final anchor in document.querySelectorAll('a[href]')) {
      final href = anchor.attributes['href'];
      if (href == null || !href.contains(_collegeLinkMarker)) continue;

      final name = _cleanText(anchor.text);
      if (name.isEmpty) continue;

      final url = _resolveUrl(base, href);
      if (url == null || !seen.add(url)) continue;

      colleges.add(MentorCollege(name: name, url: url));
    }
    return colleges;
  }

  /// 单元格里是 `<span style=...>机械工程学院</span>`，`text` 已经跨标签取全，
  /// 这里只压掉换行与连续空白（含 `&nbsp;` 解析出的不换行空格）。
  static String _cleanText(String raw) =>
      raw.replaceAll(RegExp(r'\s+'), ' ').trim();

  /// 把链接解析成绝对地址，并把 `http` 统一升级为 `https`。
  static String? _resolveUrl(Uri base, String href) {
    try {
      final resolved = base.resolve(href.trim());
      if (resolved.scheme != 'http' && resolved.scheme != 'https') return null;
      final normalized = resolved.scheme == 'http'
          ? resolved.replace(scheme: 'https')
          : resolved;
      return normalized.toString();
    } on FormatException {
      return null;
    }
  }
}
