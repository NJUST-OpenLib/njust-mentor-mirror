// 导师信息镜像的解析段。
//
// 输入是 `fetch.js` 落下来的原始产物（学院目录、名单页、档案页、照片），
// 输出是浏览页与 App 直接读取的 JSON。解析规则全部来自 `lib/src`，不在这里
// 重写第二套——页面结构变化时只改解析器。
//
// 用法：
//   dart run bin/gen.dart
//   dart run bin/gen.dart --in raw --out data
//
// 产物结构：
//   index.json            学院清单、各学院人数、全部导师的扁平索引
//   roster/<yxsh>.json    单个学院的名单
//   profile/<key>.json    单个导师的档案
//   photo/<key>.jpg       档案照片（原始字节，不重新编码）
//
// 稳定性约定（关系到仓库体积）：某份产物除了时间戳以外没有变化时，沿用上一次
// 写下的时间戳，字节完全一致，git 不会产生新对象。内容变化的文件才重写，
// 不再存在的文件会被删除。这样每周抓取的增量只有真正变化的档案。
import 'dart:convert';
import 'dart:io';

import 'package:crypto/crypto.dart';
import 'package:mentor_mirror/src/directory_parser.dart';
import 'package:mentor_mirror/src/mentor_roster.dart';
import 'package:mentor_mirror/src/mentor_roster_parser.dart';

const MentorRosterService _rosterService = MentorRosterService();
const DirectoryParser _directoryParser = DirectoryParser();

void main(List<String> argv) {
  var inDir = 'raw';
  var outDir = 'data';
  var force = false;
  for (var i = 0; i < argv.length; i += 1) {
    final key = argv[i];
    if (key == '--force') {
      force = true;
      continue;
    }
    final value = i + 1 < argv.length ? argv[i + 1] : '';
    i += 1;
    if (key == '--in') {
      inDir = value;
    } else if (key == '--out') {
      outDir = value;
    } else {
      stderr.writeln('未知参数 $key');
      exit(2);
    }
  }

  final inputDir = Directory(inDir);
  if (!inputDir.existsSync()) {
    stderr.writeln('输入目录不存在：$inDir');
    exit(1);
  }
  final outputDir = Directory(outDir)..createSync(recursive: true);
  for (final name in ['roster', 'profile', 'photo']) {
    Directory('$outDir/$name').createSync(recursive: true);
  }

  final manifestFile = File('$inDir/manifest.json');
  if (!manifestFile.existsSync()) {
    stderr.writeln('缺少 manifest.json，先跑 fetch.js');
    exit(1);
  }
  final manifest =
      jsonDecode(manifestFile.readAsStringSync()) as Map<String, dynamic>;
  final now = DateTime.now();

  // 本次应当存在的文件，收尾时据此删除上一次留下的残留。
  final expected = <String>{'$outDir/index.json'};

  // ---- 学院目录 ----
  final directoryFile = File('$inDir/directory.html');
  if (!directoryFile.existsSync()) {
    stderr.writeln('缺少 directory.html，先跑 fetch.js');
    exit(1);
  }
  final colleges = _directoryParser.parse(directoryFile.readAsStringSync());
  if (colleges.isEmpty) {
    stderr.writeln('学院目录解析为空，页面结构可能变了');
    exit(1);
  }
  final nameByYxsh = <String, String>{
    for (final college in colleges) _yxshOf(college.url)!: college.name,
  };
  stdout.writeln('学院目录：${colleges.length} 个学院');

  // ---- 名单 ----
  // 档案用 url 到 key 的映射，取自 fetch.js 的流水账；manifest 只在整院抓完时
  // 落盘，中途中断会缺映射，所以以流水账为准、manifest 兜底。
  final keyByUrl = <String, String>{};
  final ledgerFile = File('$inDir/profiles.jsonl');
  if (ledgerFile.existsSync()) {
    for (final line in ledgerFile.readAsStringSync().split('\n')) {
      if (line.trim().isEmpty) continue;
      try {
        final item = jsonDecode(line) as Map<String, dynamic>;
        final url = item['url'] as String?;
        final key = item['key'] as String?;
        if (url != null && key != null) keyByUrl[url] = key;
      } on FormatException {
        // 中断时可能留下半行。
      }
    }
  }
  for (final raw in (manifest['colleges'] as List? ?? const [])) {
    final college = raw as Map<String, dynamic>;
    for (final entry in (college['profiles'] as List? ?? const [])) {
      final item = entry as Map<String, dynamic>;
      final url = item['url'] as String?;
      final key = item['key'] as String?;
      if (url != null && key != null) keyByUrl.putIfAbsent(url, () => key);
    }
  }
  final urlByKey = <String, String>{
    for (final entry in keyByUrl.entries) entry.value: entry.key,
  };

  final people = <Map<String, Object?>>[];
  final collegeSummaries = <Map<String, Object?>>[];
  var rosterCount = 0;

  final rosterFiles = inputDir
      .listSync()
      .whereType<File>()
      .where((f) => _baseName(f.path).startsWith('roster_'))
      .toList()
    ..sort((a, b) => a.path.compareTo(b.path));

  // 输入不完整时绝不覆盖已有产物：学院数比已有的少，就说明这次只抓了部分学院
  // 或者名单页解析失败，继续写下去会把镜像删掉一大半。
  final existingRosters = _countFiles('$outDir/roster');
  if (!force && existingRosters > 0 && rosterFiles.length < existingRosters) {
    stderr.writeln(
      '本次只有 ${rosterFiles.length} 个学院的名单，已有 $existingRosters 个。'
      '输入不完整时不要覆盖已有产物，确认要覆盖请加 --force',
    );
    exit(3);
  }

  for (final file in rosterFiles) {
    final yxsh = _baseName(file.path)
        .replaceFirst('roster_', '')
        .replaceFirst('.html', '');
    final yxshValue = _yxshOf('https://x/x?yxsh=$yxsh');
    final name = nameByYxsh[yxsh] ?? '';
    final pageUrl = Uri.parse(
      'https://gsmis.njust.edu.cn/open/DsDir_View.aspx?yxsh=$yxsh',
    );

    late final MentorRoster roster;
    try {
      roster = MentorRoster(
        disciplines: _rosterService.parseRoster(
          file.readAsStringSync(),
          pageUrl: pageUrl,
        ),
        fetchedAt: now,
      );
    } on MentorParseException catch (error) {
      stderr.writeln('  $yxsh $name：解析失败（$error）');
      collegeSummaries.add({
        'yxsh': yxshValue,
        'name': name,
        'error': 'parse',
      });
      continue;
    }

    final path = '$outDir/roster/$yxsh.json';
    final payload = roster.toJson();
    _writeStable(path, payload, 'fetchedAt', now);
    expected.add(path);
    rosterCount += 1;

    for (final discipline in roster.disciplines) {
      for (final supervisor in discipline.supervisors) {
        people.add({
          'name': supervisor.name,
          'yxsh': yxshValue,
          'college': name,
          'discipline': discipline.discipline,
          'doctoral': supervisor.isDoctoral,
          // 档案页地址。浏览页要显示它，档案没抓到的导师也要有地址可查。
          'url': supervisor.url,
          if (keyByUrl[supervisor.url] != null) 'key': keyByUrl[supervisor.url],
        });
      }
    }

    collegeSummaries.add({
      'yxsh': yxshValue,
      'name': name,
      'disciplines': roster.disciplines.length,
      'supervisors': roster.supervisorCount,
      'url': pageUrl.toString(),
    });
    stdout.writeln(
      '  ${name.isEmpty ? yxsh : name}：${roster.disciplines.length} 个学科，'
      '${roster.supervisorCount} 位导师',
    );
  }

  // ---- 档案 ----
  // 只在全部学院名单都解析成功时才清理孤儿档案：某个学院的名单页解析失败时，
  // 它的导师不会进索引，此时按索引裁剪会把整院的档案误删。
  final pruneOrphans = rosterCount == rosterFiles.length;
  final referencedKeys = <String>{
    for (final person in people)
      if (person['key'] != null) person['key'] as String,
  };
  var orphan = 0;
  var profileCount = 0;
  var photoCount = 0;
  var photoBytes = 0;
  var changed = 0;
  final profileFiles = inputDir
      .listSync()
      .whereType<File>()
      .where((f) => _baseName(f.path).startsWith('profile_'))
      .where((f) => f.path.endsWith('.html'))
      .toList()
    ..sort((a, b) => a.path.compareTo(b.path));

  final existingProfiles = _countFiles('$outDir/profile');
  if (!force && existingProfiles > 0 && profileFiles.length < existingProfiles) {
    stderr.writeln(
      '本次只有 ${profileFiles.length} 份档案，已有 $existingProfiles 份。'
      '输入不完整时不要覆盖已有产物，确认要覆盖请加 --force',
    );
    exit(3);
  }

  var unmapped = 0;
  for (final file in profileFiles) {
    // 只处理 HTML；同名的 .url 旁注文件跳过。
    if (!file.path.endsWith('.html')) continue;
    final key = _baseName(file.path)
        .replaceFirst('profile_', '')
        .replaceFirst('.html', '');
    // 地址优先取档案旁边的旁注文件，其次流水账，最后 manifest。
    final sidecar = File('$inDir/profile_$key.url');
    final url = sidecar.existsSync()
        ? sidecar.readAsStringSync().trim()
        : urlByKey[key];
    if (url == null || url.isEmpty) {
      unmapped += 1;
      continue;
    }
    if (pruneOrphans && !referencedKeys.contains(key)) {
      // 名单里已经没有这个人，档案留着也没人点得到。
      orphan += 1;
      continue;
    }

    late final MentorProfile profile;
    try {
      profile = _rosterService.parseProfile(
        file.readAsStringSync(),
        pageUrl: Uri.parse(url),
        fetchedAt: now,
      );
    } on MentorParseException catch (error) {
      stderr.writeln('  档案 $key：解析失败（$error）');
      continue;
    }

    final path = '$outDir/profile/$key.json';
    // sourceUrl 是档案在源站的地址，浏览页要把它显示出来，便于对照原文。
    if (_writeStable(
      path,
      {...profile.toJson(), 'sourceUrl': url},
      'fetchedAt',
      now,
    )) {
      changed += 1;
    }
    expected.add(path);
    profileCount += 1;

    final photoFile = File('$inDir/photo_$key.jpg');
    // 没有照片的档案不产出照片文件：页面里那张是 noimage.gif 占位图。
    if (profile.photoUrl != null && photoFile.existsSync()) {
      final target = '$outDir/photo/$key.jpg';
      expected.add(target);
      final out = File(target);
      if (!out.existsSync() || out.lengthSync() != photoFile.lengthSync()) {
        photoFile.copySync(target);
      }
      photoCount += 1;
      photoBytes += photoFile.lengthSync();
    }
  }

  // ---- 总索引 ----
  final index = {
    'generatedAt': now.toIso8601String(),
    'colleges': collegeSummaries,
    'people': people,
  };
  _writeStable('$outDir/index.json', index, 'generatedAt', now);

  // ---- 清理残留 ----
  final removed = _removeStale(outputDir, expected);

  final total = _directorySize(outputDir);
  stdout.writeln('');
  if (unmapped > 0) {
    stderr.writeln('$unmapped 份档案缺少地址旁注，已跳过；重跑 fetch.js 可补齐');
  }
  stdout.writeln(
    '名单 $rosterCount 份，档案 $profileCount 份，照片 $photoCount 张（${_mb(photoBytes)}）',
  );
  stdout.writeln('导师索引 ${people.length} 条');
  if (orphan > 0) {
    stdout.writeln('名单里已不存在的档案 $orphan 份，未产出');
  }
  stdout.writeln('本次内容变化的档案 $changed 份，删除残留 $removed 个文件');
  stdout.writeln('产物总计 ${_mb(total)}，目录：$outDir');
}

/// 写入 JSON。除时间戳字段外内容与已有文件一致时沿用旧时间戳，返回是否有变化。
///
/// 这一步是仓库不膨胀的前提：档案内容没变，字节就不变，git 不会新增对象。
bool _writeStable(
  String path,
  Map<String, Object?> payload,
  String timeKey,
  DateTime now,
) {
  final file = File(path);
  var value = <String, Object?>{...payload, timeKey: now.toIso8601String()};

  if (file.existsSync()) {
    try {
      final old = jsonDecode(file.readAsStringSync());
      if (old is Map) {
        final oldAt = old[timeKey];
        if (oldAt is String) {
          final a = <String, Object?>{...old}..remove(timeKey);
          final b = <String, Object?>{...payload}..remove(timeKey);
          if (jsonEncode(a) == jsonEncode(b)) {
            value = {...payload, timeKey: oldAt};
          }
        }
      }
    } on FormatException {
      // 旧文件坏了，按新内容重写。
    }
  }

  final text = const JsonEncoder.withIndent('  ').convert(value);
  if (file.existsSync() && file.readAsStringSync() == text) return false;
  file.writeAsStringSync(text);
  return true;
}

/// 删除本次没有产出的文件，避免学院合并、档案下线后留下孤儿文件。
int _removeStale(Directory outputDir, Set<String> expected) {
  final normalized = {for (final path in expected) _normalize(path)};
  var removed = 0;
  for (final entity in outputDir.listSync(recursive: true)) {
    if (entity is! File) continue;
    if (normalized.contains(_normalize(entity.path))) continue;
    entity.deleteSync();
    removed += 1;
  }
  return removed;
}

String _normalize(String path) =>
    path.replaceAll('\\', '/').replaceFirst(RegExp(r'^\./'), '');

/// 从 `DsDir_View.aspx?yxsh=101` 这类地址里取学院编号。
String? _yxshOf(String url) {
  final match = RegExp(r'yxsh=(\d+)').firstMatch(url);
  return match?.group(1);
}

String _baseName(String path) => path.split(Platform.isWindows ? r'\' : '/').last;

/// 目录下已有的文件数，用来判断本次输入是否比已有产物少。
int _countFiles(String dir) {
  final directory = Directory(dir);
  if (!directory.existsSync()) return 0;
  return directory.listSync().whereType<File>().length;
}

int _directorySize(Directory dir) {
  var total = 0;
  for (final entity in dir.listSync(recursive: true)) {
    if (entity is File) total += entity.lengthSync();
  }
  return total;
}

String _mb(int bytes) => '${(bytes / 1048576).toStringAsFixed(2)} MB';

/// 给测试与调用方复用：同一份 url 生成的键必须与 fetch.js 的 sha1 一致。
String mentorKeyOf(String url) => sha1.convert(utf8.encode(url)).toString();
