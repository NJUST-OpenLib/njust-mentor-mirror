# 导师信息镜像 接入说明

面向接入本镜像的 App 与开发代理。本文的结论都在线上实测过，基址
`https://njust-supervisor.njust.store`。

## 1. 能力与边界

- 只读静态文件。无鉴权、无签名、无限流、无分页参数。
- 数据每周刷新一次：服务器 cron 在周日 03:30 抓取，随后生成并发布。
- 边缘缓存 TTL 为 7 天。刷新之后同 URL 的旧副本仍在有效期内，客户端拿到的最新内容
  最多滞后一周。
- 响应不带 CORS 头。移动端与桌面原生可以直接请求；浏览器里跨域 fetch 会被拦，
  需要自建代理或同源部署。
- 协议 HTTPS，支持 HTTP/2 与 gzip。

## 2. 资源清单

| 资源 | 路径 | 数量 | 体积 |
| --- | --- | --- | --- |
| 总索引 | `/data/index.json` | 1 | 956 KB，gzip 后 155 KB |
| 学院名单 | `/data/roster/{yxsh}.json` | 22 | 中位 29 KB，最大 104 KB |
| 导师档案 | `/data/profile/{key}.json` | 2629 | 中位 6.7 KB，p90 18 KB，最大 147 KB |
| 照片 | `/data/photo/{key}.webp` | 1687 | 中位 14 KB，最大 142 KB |
| 原始存档 | `/data/roster/{yxsh}.source.html`、`/data/profile/{key}.source.html` | 2651 | 抓取时的原页，未经解析 |

`/index.html`、`/browse.html`、`/api.html`、`/assets/*` 是给人看的页面，客户端不需要。

`yxsh` 是学院编号，三位数字字符串，例如 `101`。`key` 是档案地址的 SHA-1，40 位十六进制。

## 3. 必须先知道：不存在的路径返回 200

站点开了 SPA 兜底（`try_files $uri $uri/ /index.html`）。请求
`/data/roster/999.json` 或不存在的照片，返回的是 **200 加 `content-type: text/html`
加 4784 字节的首页**，不是 404。

因此判定一次 JSON 请求是否真的拿到数据，要三条同时成立：

1. 状态码为 200；
2. `content-type` 以 `application/json` 开头；
3. 响应体能被 JSON 解析。

照片同理，只有 `content-type` 为 `image/webp` 才是照片，否则按「这位导师没有照片」处理。

## 4. 数据结构

### 4.1 总索引 `/data/index.json`

```json
{
  "generatedAt": "2026-12-09T23:03:53.036000",
  "colleges": [
    {
      "yxsh": "101",
      "name": "机械工程学院",
      "disciplines": 6,
      "supervisors": 378,
      "url": "https://gsmis.njust.edu.cn/open/DsDir_View.aspx?yxsh=101"
    }
  ],
  "people": [
    {
      "name": "黄正祥",
      "yxsh": "101",
      "college": "机械工程学院",
      "discipline": "0801 力学",
      "doctoral": true,
      "url": "https://gsmis.njust.edu.cn/open/TutorInfo.aspx?dsbh=...",
      "key": "52e539002e5221d3f3f2b09144a32dd6549cb16c"
    }
  ]
}
```

`generatedAt` 是本次生成时间，形如 `2026-12-09T23:03:53.036000`，不带时区，按
`Asia/Shanghai` 理解。

`colleges` 22 条，字段：`yxsh` 学院编号、`name` 学院名称、`disciplines` 学科数、
`supervisors` 导师数、`url` 源页面地址。学院名单解析失败时该条会带 `error` 字段，
正常数据里不存在该字段。

`people` 2636 条，是全站导师的扁平索引，字段：`name` 姓名、`yxsh` 学院编号、
`college` 学院名称、`discipline` 一级学科名称（带学科代码前缀）、`doctoral` 是否博导、
`url` 档案源页面地址、`key` 档案键。

`people` 里有 7 条重复：同一位导师的同一学科在源页面出现两行，`key` 相同。按 `key`
去重后是 2629 条，与档案文件数一致。

### 4.2 学院名单 `/data/roster/{yxsh}.json`

```json
{
  "fetchedAt": "2026-12-09T23:03:53.035000",
  "yxsh": "110",
  "name": "自动化学院",
  "disciplines": [
    {
      "department": "自动化学院",
      "discipline": "0802 机械工程",
      "supervisors": [
        {
          "name": "王浩平",
          "doctoral": false,
          "url": "https://gsmis.njust.edu.cn/open/TutorInfo.aspx?dsbh=...",
          "key": "72945c80fed73e213236ae84c3eeffbc2783cfaf"
        }
      ]
    }
  ],
  "sourceUrl": "https://gsmis.njust.edu.cn/open/DsDir_View.aspx?yxsh=110"
}
```

`disciplines[].department` 是院系名称，可能与本学院的 `name` 不同（一个学院下挂多个
院系）。`disciplines[].supervisors[].key` 在档案没取到时不存在，此时只能用 `url` 指向
源站。

### 4.3 导师档案 `/data/profile/{key}.json`

```json
{
  "fetchedAt": "2026-12-09T23:03:53.034000",
  "name": "周川",
  "yxsh": "110",
  "college": "自动化学院",
  "discipline": "0811 控制科学与工程",
  "doctoral": false,
  "sections": [
    {
      "caption": "",
      "fields": [
        { "label": "姓 名", "value": "周川" },
        { "label": "技术职称", "value": "教授" }
      ]
    },
    {
      "caption": "学术兼职",
      "items": [["一行文本"], ["另一行"]]
    }
  ],
  "updatedAt": "2026-11-28",
  "photoUrl": "https://gsmis.njust.edu.cn/...",
  "sourceUrl": "https://gsmis.njust.edu.cn/open/TutorInfo.aspx?dsbh=..."
}
```

`sections` 是档案正文按小节切分的结果，元素有两种内容形态：

- `fields`：键值对数组，元素是 `{label, value}`，对应「姓名 性别 出生年月」这类两列信息。
- `items`：二维字符串数组，一行一条，对应自由段落。

`caption` 为空串表示该小节没有标题。

`updatedAt` 是源页面自己标注的更新日期，没有标注时该字段不存在。`photoUrl` 是源站照片
地址，可能 302 或 403，客户端不要直接引用，用 `/data/photo/{key}.webp`。

### 4.4 照片 `/data/photo/{key}.webp`

文件名与档案的 `key` 相同。最长边 720 像素，质量 78。2629 份档案里有 1687 份带照片，
其余 942 份没有文件，请求会命中第 3 节的 HTML 兜底。

## 5. 典型流程

1. **学院目录**：GET `/data/index.json`，用 `colleges` 渲染 22 个学院，用 `people.length`
   显示导师总数。
2. **学院导师**：GET `/data/roster/{yxsh}.json`，按 `disciplines[]` 分组渲染，组内按
   `doctoral` 分博导与硕导两段。
3. **搜索**：把 `index.json` 的 `people` 缓存到本地，在本地做过滤（姓名包含、学院相等、
   学科包含、是否博导）。一次下载 155 KB 即可离线搜索全站，比按学院逐个请求更省。
4. **导师详情**：GET `/data/profile/{key}.json`，按 `sections` 渲染；照片另发一次请求，
   失败按无照片处理。
5. **对照原文**：把 `sourceUrl` 交给系统浏览器，或打开 `/data/profile/{key}.source.html`。

## 6. 接入约定

- **主键用 `key`**。它是档案地址的 SHA-1，同一地址永远同一 key，地址变了 key 就变。
  本地数据库、缓存文件名、收藏都用它，不要用姓名。
- **去重**。`people` 有 2636 条、2629 个不同 `key`，按 `key` 去重。
- **三个时间字段含义不同**。`generatedAt` 每次生成都变；`fetchedAt` 是该条内容最后一次
  变化的时间，内容没变沿用旧值；`updatedAt` 来自源页面，可能没有。
- **判断有没有新数据**。第一次取 `index.json` 时记下响应头 `etag`，之后带
  `If-None-Match` 重请求；返回 304 表示没变，实测不消耗流量且命中边缘缓存。
- **缓存策略**。JSON 缓存 5 分钟到 1 小时；照片按 `key` 永久缓存，因为文件名由内容决定。
- **不要手动设置 `accept-encoding`**。Dart 的 http 包与 dio 默认会声明 gzip 并自动解压，
  自行设置请求头反而会拿到压缩后的原始字节。
- **忽略未知字段**。向后兼容只保证字段增加，不保证字段删除，解析时不要断言字段全集。
- **文本已经是原文**，JSON 里的值不需要再做 HTML 转义或额外的空白清理。

## 7. 最小实现（Dart）

```dart
import 'dart:convert';
import 'package:http/http.dart' as http;

class MentorMirror {
  MentorMirror({this.base = 'https://njust-supervisor.njust.store', http.Client? client})
      : _client = client ?? http.Client();

  final String base;
  final http.Client _client;

  /// 取 JSON。返回 null 表示没有数据：路径不存在会命中首页兜底，不能只看状态码。
  Future<Map<String, dynamic>?> _getJson(String path, {String? etag}) async {
    final res = await _client.get(
      Uri.parse('$base$path'),
      headers: {if (etag != null) 'if-none-match': etag},
    );
    if (res.statusCode == 304) return null;
    if (res.statusCode != 200) return null;
    final type = res.headers['content-type'] ?? '';
    if (!type.startsWith('application/json')) return null;
    return jsonDecode(utf8.decode(res.bodyBytes)) as Map<String, dynamic>;
  }

  Future<Map<String, dynamic>?> index() => _getJson('/data/index.json');

  Future<Map<String, dynamic>?> roster(String yxsh) =>
      _getJson('/data/roster/$yxsh.json');

  Future<Map<String, dynamic>?> profile(String key) =>
      _getJson('/data/profile/$key.json');

  /// 没有照片时返回 null。不要用 statusCode 判断，兜底页也是 200。
  Future<List<int>?> photo(String key) async {
    final res = await _client.get(Uri.parse('$base/data/photo/$key.webp'));
    if (res.statusCode != 200) return null;
    if (!(res.headers['content-type'] ?? '').startsWith('image/webp')) return null;
    return res.bodyBytes;
  }
}
```

Android 需要在清单里声明 `INTERNET` 权限。

## 8. 命令行自检

```sh
# 索引是否可取（应看到 generatedAt 与 colleges）
curl -s https://njust-supervisor.njust.store/data/index.json | head -c 300

# 学院名单（把 110 换成任意 yxsh）
curl -s https://njust-supervisor.njust.store/data/roster/110.json | head -c 300

# 不存在的路径返回 200 加首页，注意看 content-type
curl -s -o /dev/null -D - https://njust-supervisor.njust.store/data/roster/999.json \
  | grep -i content-type
```

## 9. 自检清单

- [ ] 所有 JSON 请求都校验了 `content-type`，而不只是状态码。
- [ ] 照片缺失时显示占位图，不把 HTML 兜底页当图片解码。
- [ ] 用 `key` 去重，导师总数与学院列表分别来自 `people` 与 `colleges`。
- [ ] 详情页能处理 `sections[].items` 与 `sections[].fields` 两种形态。
- [ ] `updatedAt`、`photoUrl`、`key` 缺失时都不崩。
- [ ] 轮询用 `If-None-Match`，304 时不重绘界面。
