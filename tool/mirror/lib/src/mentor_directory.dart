/// 研究生院「导师介绍」页面的内容模型。
///
/// 该页面（`https://gs.njust.edu.cn/dsjs/list.htm`）正文只有一张两列表格：
/// 学院名称 + 该学院导师目录的官方入口。这里只保留这两列，序号由界面按顺序
/// 生成，不入存档——它是表格的视觉排版，不是数据。
///
/// 学院名称与地址**全部来自运行时解析**，不在代码里维护任何学院清单：学校的
/// 学院会合并、改名、新增，写死在代码里一定过期。
class MentorCollege {
  const MentorCollege({required this.name, required this.url});

  /// 学院名称，取链接文字。
  final String name;

  /// 该学院导师目录的官方地址（`gsmis.njust.edu.cn/open/DsDir_View.aspx`）。
  final String url;

  Map<String, Object?> toJson() => {'name': name, 'url': url};

  /// 单条解析。字段缺失或类型不对返回 null，整份存档里的坏行直接跳过，
  /// 不因为一行脏数据丢掉整份缓存。
  static MentorCollege? fromJson(Object? raw) {
    if (raw is! Map) return null;
    final name = raw['name'];
    final url = raw['url'];
    if (name is! String || url is! String) return null;
    final trimmedName = name.trim();
    final trimmedUrl = url.trim();
    if (trimmedName.isEmpty || trimmedUrl.isEmpty) return null;
    return MentorCollege(name: trimmedName, url: trimmedUrl);
  }

  @override
  bool operator ==(Object other) =>
      other is MentorCollege && other.name == name && other.url == url;

  @override
  int get hashCode => Object.hash(name, url);
}

/// 一次抓取得到的完整学院目录，附带抓取时间（缓存新鲜度按它判断）。
class MentorDirectory {
  const MentorDirectory({required this.colleges, required this.fetchedAt});

  final List<MentorCollege> colleges;

  /// 抓到这份数据的时间。来自本地时钟，只用于判断七天缓存是否过期。
  final DateTime fetchedAt;

  bool get isEmpty => colleges.isEmpty;

  Map<String, Object?> toJson() => {
    'fetchedAt': fetchedAt.toIso8601String(),
    'colleges': [for (final college in colleges) college.toJson()],
  };

  /// 整份存档解析。结构不对或学院列表为空返回 null——空目录等同于没抓到
  /// 数据，留着它只会让页面显示一个空列表，不如当作没有缓存重新抓。
  static MentorDirectory? fromJson(Object? raw) {
    if (raw is! Map) return null;
    final fetchedAtRaw = raw['fetchedAt'];
    final collegesRaw = raw['colleges'];
    if (fetchedAtRaw is! String || collegesRaw is! List) return null;
    final fetchedAt = DateTime.tryParse(fetchedAtRaw);
    if (fetchedAt == null) return null;
    final colleges = <MentorCollege>[];
    for (final item in collegesRaw) {
      final college = MentorCollege.fromJson(item);
      if (college != null) colleges.add(college);
    }
    if (colleges.isEmpty) return null;
    return MentorDirectory(colleges: colleges, fetchedAt: fetchedAt);
  }
}
