# NJUST 导师信息镜像

把南京理工大学研究生院的导师目录、导师档案、档案照片抓取并解析成纯静态数据，供 App 与网页直接读取。源站 `gsmis.njust.edu.cn` 在瑞数动态防护后面，抓取只能在发布阶段用模拟浏览器完成，读取方不参与抓取。

## 目录

1. `fetch.js` 抓取脚本。取学院目录、各学院名单、全部导师档案与照片，落成原始页面。
2. `src/` 解析与生成。`parse/` 解析原始页面，`gen.js` 写 JSON 产物与详情外壳，`photos.js` 把照片转成 WebP。
3. `index.html` 门户首页，面向访问者的落地页；`api.html` 接口与字段说明。两页都由生成器写出。
4. `assets/` 详情页与首页共用的样式 `site.css`、详情渲染脚本 `detail.js`，由生成器写出。
5. `data/` 镜像产物。浏览页与 App 只读这里的内容。**进主分支的是历史快照，不再随抓取更新**，正式产物只留在本地与自己的服务器上。
6. `raw/` 原始页面、照片、流水账。**不入库**，可用 `node fetch.js` 重新生成。
7. `logs/` 抓取日志。**不入库**。
8. `deploy/` 发布与定时脚本。`publish.sh` 把五项产物发布到目标目录，有 `rsync` 走增量，没有就 tar 全量。`update.sh` 供服务器上的 cron 或 systemd timer 调用，串联抓取、生成、发布。`warm.sh` 预热边缘缓存。`服务器部署说明.md` 是服务器侧的完整步骤。
9. `API.md` 接入说明，给读这份数据的 App 与开发代理看：资源地址、字段定义、判定规则、最小实现与自检清单。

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

## 解析与生成

解析在 `src/`，只有 Node 一个运行时，依赖 `cheerio`、`sharp`、`bmp-js`，不需要 Flutter 或 Dart。

```
node src/gen.js
```

参数：

| 参数 | 说明 |
| --- | --- |
| `--in <目录>` | 原始页面目录，默认 `raw` |
| `--out <目录>` | 产物目录，默认 `data` |
| `--site <目录>` | 站点根目录，默认 `--out` 的上一级 |
| `--force` | 输入不完整时也覆盖已有产物 |
| `--no-source` | 不写原始页面存档 |

两条安全约定：

1. 输入不完整时拒绝覆盖。本次解析到的学院数或档案数比已有产物少，脚本以退出码 3 结束并说明原因，避免一次局部抓取把镜像删掉一大半。确实要覆盖时加 `--force`。
2. 内容没变就不动字节。某份产物除时间戳以外没有变化时，沿用上一次写下的时间戳，文件字节完全一致，git 不产生新对象。名单、档案、照片、索引都按这个规则写，删掉的文件会在收尾时清理。照片的处理方式是把源文件重新编码再和已有文件逐字节比对，相同就不落盘。

## 产物

| 路径 | 数量 | 体积 | 内容 |
| --- | --- | --- | --- |
| `data/index.json` | 1 | 0.91 MB | 22 个学院与 2636 条导师索引 |
| `data/roster/<yxsh>.json` | 22 | 0.7 MB | 单院名单，按一级学科分组 |
| `data/profile/<key>.json` | 2629 | 22.9 MB | 单份档案，平均 8.9 KB |
| `data/photo/<key>.webp` | 1687 | 32.0 MB | 档案照片，平均 19.4 KB |
| `data/img/<sha1>.<ext>` | 66 | 9.7 MB | 存档页引用的其他图片，按地址的 SHA-1 命名 |
| `data/roster.html`、`data/profile.html` | 2 | 1 KB | 详情页外壳，按地址参数取 JSON |
| `data/roster/<yxsh>.source.html` | 22 | 2.2 MB | 学院名单的原始页面存档 |
| `data/profile/<key>.source.html` | 2629 | 125.7 MB | 导师档案的原始页面存档 |

`key` 是导师档案地址的 SHA-1。同一位导师挂在多个学科下时，索引里出现多条，档案只有一份。939 位导师在源站本身就是占位图，没有照片文件。

`data/` 下 7059 个文件，194.06 MB。连同 `index.html`、`api.html`、`browse.html` 与 `assets/` 两个文件，整站 7064 个文件。

详情页只有两个固定的 HTML 外壳，不逐份生成：

| 地址 | 读取的 JSON |
| --- | --- |
| `data/roster.html?yxsh=<yxsh>` | `data/roster/<yxsh>.json` |
| `data/profile.html?key=<key>` | `data/profile/<key>.json` |

外壳共用 `assets/detail.js` 渲染，样式在 `assets/site.css`。学院页每个学科一张卡片，卡片内先列博导，画一条分割线，再列硕导；只有一个组时不画线。学科卡片的标题只写学科名，页头已经是学院名，院系字段仅在带下属单位时补出来（如「格莱特研究院」）。这样做的前提是每一份 JSON 自身足够完整：名单里带学院编号、名称与源页面地址，每位导师带自己的档案键；档案里带所属学院、学科与导师类别。所以外壳取一份 JSON 就能把页面渲染完整，不必再取总索引。

外壳需要 HTTP 环境。以 `file://` 直接打开时浏览器会拦住 `fetch`，页面只显示读取失败的提示；这种情况应当打开同目录的 `.source.html` 原始存档。

照片统一缩到最长边不超过 720 像素，质量 78，转 WebP。源站给的照片最大到 2000×2667，页面里显示宽度不到 100 像素，保持原始尺寸没有意义。源站有 12 张照片扩展名写着 `.jpg`，内容其实是 BMP，`sharp` 读不了，改用 `bmp-js` 解码后再编码。另有 3 张源文件不是图片（其中一份是 9 个字节的 `xxxxxxxxx`），转码失败，不产出照片文件，页面退回姓名首字。

原始存档页里的图片也下载到本地。照片本体直接指向 `../photo/<key>.webp`，模板装饰图与论文插图取到后存成 `data/img/img_<sha1>.<ext>`，脚本、内联样式与 `@import` 全部移除。存档页共 22165 个 `img` 标签，去重后本地引用 1754 个，缺失 0 个。仍有 81 处指向源站，是抓取时返回 302、403 或非图片内容的地址（`www.x-mol.com` 60 处、`onlinelibrary.wiley.com` 4 处等），这些保留原地址交浏览器再试。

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
      "discipline": "0801 力学", "doctoral": true,
      "url": "https://gsmis.njust.edu.cn/open/TutorInfo.aspx?dsbh=...",
      "key": "52e5390..." }
  ]
}
```

`people` 里的 `url` 是档案页在源站的地址，浏览页要显示它；`key` 指向 `data/profile/<key>.json`。档案没抓到的导师也有 `url`，能直接跳源站看。

单院名单结构：

```json
{
  "fetchedAt": "2026-12-09T17:45:33.121000",
  "yxsh": "101",
  "name": "机械工程学院",
  "disciplines": [
    { "department": "机械工程学院", "discipline": "0801 力学",
      "supervisors": [
        { "name": "黄正祥", "url": "https://gsmis.njust.edu.cn/open/TutorInfo.aspx?...",
          "doctoral": true, "key": "52e5390..." }
      ] }
  ],
  "sourceUrl": "https://gsmis.njust.edu.cn/open/DsDir_View.aspx?yxsh=101"
}
```

`supervisors` 里没有 `key` 的导师，是名单里有、档案这次没取到的，详情页只能链到源页面。

档案结构以「小节」为单位，按源页出现顺序排列。键值表存 `fields`，自由内容存 `items`：

```json
{
  "fetchedAt": "2026-12-09T17:45:33.121000",
  "name": "廖文和",
  "yxsh": "101",
  "college": "机械工程学院",
  "discipline": "0801 力学",
  "doctoral": true,
  "sections": [
    { "caption": "", "fields": [{ "label": "姓 名", "value": "廖文和" }] },
    { "caption": "指导学科", "fields": [{ "label": "学科专业(主)", "value": "080201|机械制造及其自动化" }] },
    { "caption": "科研项目", "items": [["1. 增材制造"], ["2. 卫星设计与制造"]] }
  ],
  "updatedAt": "2019年11月13日",
  "photoUrl": "https://gsmis.njust.edu.cn/open/GetPhotoFile.aspx?...",
  "sourceUrl": "https://gsmis.njust.edu.cn/open/TutorInfo.aspx?dsbh=..."
}
```

`fetchedAt` 是这份档案内容最后一次抓取的时间，`sourceUrl` 是档案页地址，`updatedAt` 是源页面右上角标注的「更新日期」，页面没有这个标注时该键不存在。`updatedAt` 在 JSON 里保留原文（如 `2019年11月13日`），详情页与抓取时间一样按年月日展示（`2026年12月9日 17:45`）。`photoUrl` 是照片在源站的地址，镜像里的照片固定为 `data/photo/<key>.webp`。

需要留意：因为产物按「内容没变就不动字节」写，同一份档案内容长期不变时 `fetchedAt` 会停在它上一次变化的日期，不是每次抓取的时间。要看整体更新时间看 `index.json` 的 `generatedAt`。

`items` 的每条是一行的单元格数组。单段文字只有一个单元格，表格行按列展开。

## 页面

三个零依赖的静态页面，都不需要构建：

- `index.html` 是落地页：一句话说明这是查什么的、四个总量数字、两条特点（全校覆盖、原页可对照）、22 个学院入口、关于本站。点学院名进 `data/roster.html?yxsh=`。
- `api.html` 是接口与字段说明：调用方式、五张字段表、使用约定、数据完整度。首页页脚链到这里。
- `browse.html` 是交互浏览：顶部按学院、姓名、学科、导师类别过滤，共 2636 条索引一次加载，筛选在本地完成。点姓名从 `data/profile/<key>.json` 取档案，从 `data/photo/<key>.webp` 取照片，只取当前这一份。深色模式跟随系统，右上角可手动切换；地址栏带 `#/<key>`，可以直接分享某位导师。键盘 `/` 聚焦搜索框，`Esc` 关闭档案面板。

首页与接口页在窄屏下的版式：640 像素以下按钮占满一行、特点卡片单列、学院卡片两列、字段表在容器内横向滚动。

页面与 `data/` 在同一目录树里，放到任意静态服务器都能直接用，不需要构建。仓库自带的 GitHub Pages 也能看到，但那份 `data/` 是历史快照，不再随抓取更新，正式入口请部署到自己的服务器（见下）。

## 本地预览

详情页由 `assets/detail.js` 取同目录 JSON 渲染，必须经 HTTP 访问。直接双击 `index.html` 或用 `file://` 打开时，浏览器会拦掉 `fetch`，学院页与档案页只显示读取失败的提示。

在仓库根目录起一个静态服务，绑定全部网卡，端口 8802：

```
python -m http.server 8802 --bind 0.0.0.0 --directory .
```

也可以用 `node` 起，效果相同：

```
npx --yes http-server -a 0.0.0.0 -p 8802 -c-1 .
```

启动后按机器的实际地址访问：

| 访问来源 | 地址 |
| --- | --- |
| 本机 | `http://127.0.0.1:8802/` |
| 同一局域网的其他设备 | `http://<本机内网 IPv4>:8802/` |
| 装了 Tailscale 的任意设备 | `http://<Tailscale IPv4>:8802/` |

内网地址用 `ipconfig` 查看，取「以太网」或「WLAN」下的 IPv4。绑定 `0.0.0.0` 后，同一网段的手机、平板可以直接用这个地址打开，用于检查移动端排版；只在本机看的话，`--bind 127.0.0.1` 就够。

几个注意点：

1. 端口被占用时换一个，`OSError: [WinError 10048]` 就是这个原因。
2. Windows 首次监听新端口会弹防火墙提示，选「专用网络」允许即可；只允许公用网络会挡住局域网设备。
3. `python -m http.server` 是单线程的，一次只处理一个请求。预览够用，压测或多人同时访问不要用它。
4. 它是目录列表服务，会暴露仓库根的 `raw/`、`logs/`、`node_modules/`。只在可信网络里开，看完就停。
5. 停止服务按 `Ctrl+C`；在后台启动的用 `netstat -ano | findstr :8802` 查到 PID 后 `taskkill /PID <PID> /F`。

确认服务真的起来了，四条请求都应为 200：

```
curl -o /dev/null -w "%{http_code}\n" http://127.0.0.1:8802/
curl -o /dev/null -w "%{http_code}\n" "http://127.0.0.1:8802/data/roster.html?yxsh=101"
curl -o /dev/null -w "%{http_code}\n" "http://127.0.0.1:8802/data/profile.html?key=52e539002e5221d3f3f2b09144a32dd6549cb16c"
curl -o /dev/null -w "%{http_code}\n" http://127.0.0.1:8802/data/index.json
```

前三项返回 200 只说明外壳与数据都在，页面是否渲染正常要在浏览器里看：首页应列出 22 个学院，点学院名进名单页，点姓名进档案页，档案页顶部有来源页面、抓取时间、页面更新日期三项。

## 托管

```
https://course-cdn.njust.store/NJUSTSchedule/mentor/
```

对应四个地址：`index.json`、`roster/<yxsh>.json`、`profile/<key>.json`、`photo/<key>.webp`。

## 部署

`deploy/publish.sh` 把 `index.html`、`api.html`、`browse.html`、`assets/`、`data/` 同步到目标目录，目标整体替换，不会留下上一次的孤儿文件。

```
./deploy/publish.sh user@host:/srv/mentor-mirror/public
./deploy/publish.sh user@host:/srv/mentor-mirror/public --dry-run   # 只报体积与传输方式，不传数据
```

传输方式自动选择：本机有 `rsync` 时走 `rsync -az --delete`，只传变化的文件；没有 `rsync` 时走 `tar` 经 `ssh` 全量直传。目标写成普通路径时按本机目录处理，方便自检。

整站 194 MB，共 7064 个文件，其中原始页面存档 126 MB，照片 32 MB，存档页插图 9.7 MB，JSON 24 MB。有 `rsync` 时日常增量通常在几 MB 以内。

服务器侧部署（抓取、生成、定时都在服务器上执行）见 `deploy/服务器部署说明.md`，对应的交付包在 `deploy/dist/`。

## 自动抓取（可选）

`.github/workflows/fetch.yml` 只在手动触发时跑，产物打包成 artifact 保存 3 天，**不提交进仓库**。日常更新建议在本地机器上跑：

```
node fetch.js
node src/gen.js
./deploy/publish.sh user@host:/srv/mentor-mirror/public
```

几条与体积有关的约定：

1. `raw/` 是中间文件，不进仓库。缓存命中时 `fetch.js` 会跳过已有档案与照片，只抓新增的部分。
2. `data/` 不进仓库，产物只在本地与自己的服务器上。仓库里保留的那份是历史快照，不再更新。
3. 手动指定 `yxsh` 或 `max_profiles` 时按试跑处理，产物写到 `data-preview/` 且不覆盖正式产物。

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

学校调整页面结构时，改 `src/parse/` 下的解析器，重新执行 `node src/gen.js` 即可，不必重新抓取，`raw/` 保留着原始页面。

页面地址、Cookie 名、防护脚本形态变化时，才需要动 `fetch.js`。
