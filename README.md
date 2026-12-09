# NJUST 导师信息镜像

把南京理工大学研究生院的导师目录、导师档案、档案照片抓取并解析成纯静态数据，供 App 与网页直接读取。源站 `gsmis.njust.edu.cn` 在瑞数动态防护后面，抓取只能在发布阶段用模拟浏览器完成，读取方不参与抓取。

## 目录

1. `fetch.js` 抓取脚本。取学院目录、各学院名单、全部导师档案与照片，落成原始页面。
2. `tool/mirror/` 解析程序。独立 Dart 包，把原始页面解析成 JSON 产物。
3. `index.html` 浏览页。纯静态，读 `data/` 下的 JSON，可直接用 GitHub Pages 托管。
4. `data/` 镜像产物。App 与浏览页只读这里的内容，进主分支。
5. `raw/` 原始页面、照片、流水账。**不入库**，可用 `node fetch.js` 重新生成。
6. `logs/` 抓取日志。**不入库**。

## 抓取

要求 Node 20 以上。

```
npm install --ignore-scripts
node fetch.js
```

`--ignore-scripts` 是必须的：依赖里的 `canvas` 要本地编译，没有 MSVC 时安装会失败，而抓取流程不使用它的绘图能力。首次运行会自动给 `node_modules/sdenv` 补一个纯 JS 的 `documentAll` 垫片。

参数：

| 参数 | 说明 |
| --- | --- |
| `--out <目录>` | 输出目录，默认当前目录，产物落在其下的 `raw/` |
| `--yxsh 101,102` | 只抓指定学院 |
| `--max-profiles 20` | 限制档案数量，用于试跑 |
| `--delay 150` | 两次请求的间隔毫秒数 |
| `--roster-only` | 只抓名单，不抓档案 |
| `--browse-only` | 只重建 `raw/index.html`，不联网 |

中断后重新执行同一条命令即可续抓，已存在的 `raw/profile_<sha1>.html` 会跳过。

## 目录页

抓取结束时自动生成 `raw/index.html`，双击即可在浏览器打开。按学院折叠列出全部导师，点姓名打开抓下来的原始档案页，有照片的显示缩略图，顶部输入框按姓名筛选。学院标题右侧是原始名单页。这一页看的是原始 HTML，用于排查解析问题。

只重建这一页、不重新抓取：

```
node fetch.js --browse-only
```

## 解析

解析在本仓库的 `tool/mirror/`，是独立的 Dart 包，只依赖 `html` 与 `crypto`，不需要 Flutter。

```
cd tool/mirror
dart pub get
dart run bin/gen.dart --in ../../raw --out ../../data
```

参数：

| 参数 | 说明 |
| --- | --- |
| `--in <目录>` | 原始页面目录，默认 `raw` |
| `--out <目录>` | 产物目录，默认 `data` |
| `--force` | 输入不完整时也覆盖已有产物 |

两条安全约定：

1. 输入不完整时拒绝覆盖。本次解析到的学院数或档案数比已有产物少，脚本以退出码 3 结束并说明原因，避免一次局部抓取把镜像删掉一大半。确实要覆盖时加 `--force`。
2. 内容没变就不动字节。某份产物除时间戳以外没有变化时，沿用上一次写下的时间戳，文件字节完全一致，git 不产生新对象。名单、档案、照片、索引都按这个规则写，删掉的文件会在收尾时清理。

## 产物

| 路径 | 数量 | 体积 | 内容 |
| --- | --- | --- | --- |
| `data/index.json` | 1 | 0.59 MB | 22 个学院与 2636 条导师索引 |
| `data/roster/<yxsh>.json` | 22 | 1.3 MB | 单院名单，按一级学科分组 |
| `data/profile/<key>.json` | 2629 | 22.1 MB | 单份档案，平均 9 KB |
| `data/photo/<key>.jpg` | 1690 | 208.7 MB | 档案照片，原始字节 |

`key` 是导师档案地址的 SHA-1。同一位导师挂在多个学科下时，索引里出现多条，档案只有一份。939 位导师在源站本身就是占位图，没有照片文件。

`index.json` 结构：

```json
{
  "generatedAt": "2026-12-09T13:34:00.000000",
  "colleges": [
    { "yxsh": "101", "name": "机械工程学院", "disciplines": 6, "supervisors": 378,
      "url": "https://gsmis.njust.edu.cn/open/DsDir_View.aspx?yxsh=101" }
  ],
  "people": [
    { "name": "黄正祥", "yxsh": "101", "college": "机械工程学院",
      "discipline": "0801 力学", "doctoral": true, "key": "52e5390..." }
  ]
}
```

档案结构以「小节」为单位，按源页出现顺序排列。键值表存 `fields`，自由内容存 `items`：

```json
{
  "name": "廖文和",
  "fetchedAt": "2026-12-09T13:34:00.000000",
  "sections": [
    { "caption": "", "fields": [{ "label": "姓 名", "value": "廖文和" }] },
    { "caption": "指导学科", "fields": [{ "label": "学科专业(主)", "value": "080201|机械制造及其自动化" }] },
    { "caption": "科研项目", "items": [["1. 增材制造"], ["2. 卫星设计与制造"]] }
  ]
}
```

`items` 的每条是一行的单元格数组。单段文字只有一个单元格，表格行按列展开。

## 浏览页

`index.html` 是零依赖的静态页面，直接用浏览器打开或放进任意静态托管都能用：

- 顶部按学院、姓名、学科、导师类别过滤，共 2636 条索引一次加载，筛选在本地完成。
- 点姓名从 `data/profile/<key>.json` 取档案，从 `data/photo/<key>.jpg` 取照片，只取当前这一份。
- 深色模式跟随系统，右上角可手动切换；地址栏带 `#/<key>`，可以直接分享某位导师。
- 键盘 `/` 聚焦搜索框，`Esc` 关闭档案面板。

部署到 GitHub Pages：仓库设置里 Pages 的 Source 选 `Deploy from a branch`，分支选 `master`，目录选 `/ (root)`。页面与 `data/` 是同一目录树，不需要构建。

## 托管

```
https://course-cdn.njust.store/NJUSTSchedule/mentor/
```

对应四个地址：`index.json`、`roster/<yxsh>.json`、`profile/<key>.json`、`photo/<key>.jpg`。

## 自动更新

`.github/workflows/fetch.yml` 每周一北京时间 02:00 跑一次，也可以手动触发。

流程：检出仓库 → 装 Node 与 Dart → 复用 `raw/` 缓存 → 抓取 → 解析 → 产物有变化才提交并推送到 `master`。

几条与仓库体积有关的约定：

1. `raw/` 是中间文件，不进仓库，用 `actions/cache` 复用。缓存命中时 `fetch.js` 会跳过已有档案与照片，只抓新增的部分。
2. `data/` 进主分支，但因为「内容没变就不动字节」，一次周更真正新增的对象只有变化的档案与照片，通常几十个文件。当前全量是 232 MB，其中照片 209 MB，照片在源站几乎不变。
3. 抓取完不传 artifact。Actions 的产物存储免费额度只有 500 MB，一份全量原始页面就接近 300 MB，每周一份会撑爆配额。
4. 手动指定 `yxsh` 或 `max_profiles` 时按试跑处理，产物写到 `data-preview/` 且不提交，避免局部数据覆盖完整镜像。

触发器里的 `yxsh` 与 `max_profiles` 留空表示全量。

## 抓取原理

源站用瑞数动态防护，直接请求返回 412，正文是每次都不相同的混淆 JS。流程分五步：

1. 请求目标页得到 412 挑战页，从 `Set-Cookie` 取出 `FSSBBIl1UgzbN7NS`（HttpOnly，约十年有效）。
2. 带 `NS` 请求挑战页里的外链脚本，得到虚拟机主体。
3. 用 `sdenv` 建 jsdom 环境执行虚拟机。该站变体不产生 `$_ts`，配置在 `<meta content="qq…qq|…|…">` 里，所以不能用现成的 check 流程。
4. 轮询 cookie 罐取 `FSSBBIl1UgzbN7NT`，长度 237，实测 60 秒内有效，脚本按 45 秒主动续期。
5. 带 `NS` 与 `NT` 重新请求，得到真实页面。

一个 `NT` 连续请求 12 份档案全部成功，每份约 0.5 秒，续期耗时 0.5 至 1.0 秒。

无头浏览器三种启动方式（`headless: true`、加 `AutomationControlled`、`headless: 'shell'`）全部返回 412，正文仅 39 字符，服务端直接拒发挑战页，因此不走浏览器方案。

连接上的一个坑：校内站点同时有 A 与 AAAA 记录，机房到 IPv6 没有路由。Node 默认同时尝试两种地址族，每次只等 250 毫秒，于是先撞 `ENETUNREACH` 再对 IPv4 报 `ETIMEDOUT`，看起来像网络不通。`fetch.js` 里把连接选项固定成 `family: 4` 并关掉 `autoSelectFamily`，行为才与 curl 一致。

## 更新流程

学校调整页面结构时，改 `tool/mirror/lib/src/` 下的解析器，重新执行 `bin/gen.dart` 即可，不必重新抓取，`raw/` 保留着原始页面。

页面地址、Cookie 名、防护脚本形态变化时，才需要动 `fetch.js`。
