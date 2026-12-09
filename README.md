# NJUST 导师信息镜像

把南京理工大学研究生院的导师目录、导师档案、档案照片抓取并解析成纯静态数据，供 App 直接读取。源站 `gsmis.njust.edu.cn` 在瑞数动态防护后面，抓取只能在本机模拟浏览器环境完成，App 运行时不参与抓取。

## 目录

1. `fetch.js` 抓取脚本。取学院目录、各学院名单、全部导师档案与照片，落成原始页面。
2. `package.json` 与 `package-lock.json` 依赖清单。
3. `data/` 托管产物。App 只读这里的内容。
4. `raw/` 原始页面、照片、流水账。**不入库**，可用 `node fetch.js` 重新生成。
5. `logs/` 抓取日志。**不入库**。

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

抓取结束时自动生成 `raw/index.html`，双击即可在浏览器打开。按学院折叠列出全部导师，点姓名打开抓下来的原始档案页，有照片的显示缩略图，顶部输入框按姓名筛选。学院标题右侧是原始名单页。

只重建这一页、不重新抓取：

```
node fetch.js --browse-only
```

它只读 `raw/` 里已有的文件，不需要安装依赖，也不需要联网。缺少对应档案文件的导师不会出现在页面上。


## 解析

解析不放在本仓库，脚本留在 App 仓库，复用 App 的解析器，保证镜像与界面用同一套规则。

```
dart run tool/gen_mentor_mirror.dart \
  --in ../njust-mentor-mirror/raw \
  --out ../njust-mentor-mirror/data
```

在 `schedule` 仓库根目录执行。`--in` 指向本仓库的 `raw/`，`--out` 指向本仓库的 `data/`。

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

## 托管

产物按目录结构原样上传，App 侧前缀：

```
https://course-cdn.njust.store/NJUSTSchedule/mentor/
```

对应四个地址：`index.json`、`roster/<yxsh>.json`、`profile/<key>.json`、`photo/<key>.jpg`。

## 抓取原理

源站用瑞数动态防护，直接请求返回 412，正文是每次都不相同的混淆 JS。流程分五步：

1. 请求目标页得到 412 挑战页，从 `Set-Cookie` 取出 `FSSBBIl1UgzbN7NS`（HttpOnly，约十年有效）。
2. 带 `NS` 请求挑战页里的外链脚本，得到虚拟机主体。
3. 用 `sdenv` 建 jsdom 环境执行虚拟机。该站变体不产生 `$_ts`，配置在 `<meta content="qq…qq|…|…">` 里，所以不能用现成的 check 流程。
4. 轮询 cookie 罐取 `FSSBBIl1UgzbN7NT`，长度 237，实测 60 秒内有效，脚本按 45 秒主动续期。
5. 带 `NS` 与 `NT` 重新请求，得到真实页面。

一个 `NT` 连续请求 12 份档案全部成功，每份约 0.5 秒，续期耗时 0.5 至 1.0 秒。

无头浏览器三种启动方式（`headless: true`、加 `AutomationControlled`、`headless: 'shell'`）全部返回 412，正文仅 39 字符，服务端直接拒发挑战页，因此不走浏览器方案。

## 更新流程

学校调整页面结构时，需要同时改本仓库的抓取参数与 `schedule` 仓库的解析规则，重新执行抓取与解析，再上传产物。只改解析规则时不必重新抓取，`raw/` 保留着原始页面。
