# 部署与定期更新

这份说明描述两件事：把产物发布到站点目录，以及在机器上定期执行抓取、生成、发布。

抓取与生成都只需要 Node 一个运行时（`cheerio`、`sharp`、`bmp-js`）。解析程序原本是 Dart，已整体改写为 Node，不再需要 Dart。

> 状态：抓取、生成、发布已经整段跑在服务器上，由 cron 每周日 03:30 触发 `deploy/update.sh`。`publish.sh` 与 `warm.sh` 都可以单独照用。

## 一、环境要求

执行抓取的机器：

1. Node 20 以上。抓取用到 `https` 与 `sdenv`，实测 22 可用。
2. `ssh`。Windows 上用 Git Bash 自带的那套即可。
3. 到目标机器的 ssh 免密登录，`publish.sh` 不做交互式输密码。
4. `rsync` 可选。有就增量发布，没有就退到 tar 全量，两者都能用。

托管站点：

1. 任意静态服务器。nginx 指目录即可，不需要 rewrite，也不需要反向代理。
2. 一个可写的站点目录，例如 `/srv/mentor-mirror/public`。

## 二、首次准备

安装依赖只做一次：

```
cd njust-mentor-mirror
npm install --ignore-scripts --no-audit --no-fund
```

`--ignore-scripts` 不能省。抓取依赖里的 `canvas` 需要本地编译工具链，抓取流程并不使用它的绘图能力，跳过编译即可。

站点目录：

```
sudo mkdir -p /srv/mentor-mirror/public
sudo chown -R "$USER":"$USER" /srv/mentor-mirror
```

nginx 里把站点指向这个目录，`root` 写绝对路径，`index` 用 `index.html`。页面与数据全部是相对路径，不要改任何 URL。JSON 建议开 `gzip`，`index.json` 压缩后大约降到十分之一。

## 三、手动跑一次

三条命令，按顺序执行。中间任何一步中断，重跑同一条即可续上。

```
node fetch.js                                    # 抓取，产物落 raw/
node src/gen.js                                  # 生成，产物落 data/
./deploy/publish.sh user@host:/srv/mentor-mirror/public
```

想先看会传哪些文件：

```
./deploy/publish.sh user@host:/srv/mentor-mirror/public --dry-run
```

抓取支持两个常用参数：`--yxsh 101` 只抓某个学院，`--max-profiles 5` 限制档案数量。这两个参数一加，`src/gen.js` 会按试跑处理，产物写到 `data-preview/`，不会覆盖正式的 `data/`。

耗时参考：一份档案约 0.5 秒，全量 2629 份档案加 1690 张照片，抓取约 13 分钟；生成要重新编码全部照片，约 100 秒。Cookie 每 45 秒主动续期，续期一次耗时 0.5 到 1.0 秒。

### 发布脚本的两种传输方式

`publish.sh` 发布 `index.html`、`api.html`、`browse.html`、`assets/`、`data/` 五项，目标目录整体替换，不会残留上一次的孤儿文件。传输方式按环境自动选择：

1. 目标是 `user@host:路径` 且本机有 `rsync`：走 `rsync -az --delete`，只传变化的文件，日常增量通常几 MB。
2. 其余情况（本机没有 `rsync`，或目标写成本机目录）：走 `tar` 打包后经 `ssh` 直传，先解到目标同级的 `.<目录名>.incoming`，再整体换过去，最后删掉 `.<目录名>.old`。这一步是全量，186 MB 实测本机写盘约 32 秒，跨网主要看上行带宽。

Git Bash 默认不带 `rsync`。需要增量的话，装一个 MSYS2 的 `rsync` 包，或直接从 <https://github.com/rsyncproject/rsync> 的 Windows 构建里取 `rsync.exe` 放进 PATH。不装也能正常发布，只是每次都全量。

`--dry-run` 在两种方式下都只打印体积、文件数与将采用的传输方式，不传任何数据。

目标写成本机路径时，脚本按本机目录处理，用来自检或往本地另一块盘拷贝：

```
./deploy/publish.sh /tmp/mentor-pub
```

### 预热边缘缓存

站点在 EdgeOne 后面，边缘缓存 TTL 是 7 天。`deploy/warm.sh` 把站点目录里的每个文件当
URL 请求一遍，让解析到的边缘节点各存一份：

```
./deploy/warm.sh /srv/mentor-mirror/public 112.84.131.71 116.153.78.57
```

不给节点 IP 就按本机 DNS 解析结果预热，解析出几个节点就只暖几个。请求必须带浏览器同款
`Accept-Encoding`：源站开了 gzip，响应带 `Vary: Accept-Encoding`，边缘按编码分副本，
不带编码暖出来的是另一份，浏览器仍然不命中。

预热不能替换已缓存的旧内容。同 URL 的旧副本还在 7 天有效期内时，请求直接命中旧副本，
发布后的新内容要等 TTL 过期或去控制台刷新缓存才可见。

## 四、定期触发

### 方式一：Windows 任务计划程序

仓库里带 `deploy/update.cmd`，它按顺序执行抓取、生成、发布，并把输出追加到 `logs/update.log`。先手动跑一次确认无误：

```
deploy\update.cmd
```

发布目标通过环境变量传入，写进任务里比较省事。注册一个每周一凌晨 2 点执行的任务：

```
schtasks /create /tn "导师镜像更新" /tr "F:\Github\njust-mentor-mirror\deploy\update.cmd" /sc weekly /d MON /st 02:00 /rl highest
```

`/tr` 里的路径必须写成绝对路径。任务默认以当前用户身份运行，勾选「不管用户是否登录都要运行」才会在没登录桌面时执行。跑起来的窗口一闪而过是正常的，进度看 `logs/update.log`。

### 方式二：本机 cron

如果本机是 Linux 或 WSL，用 cron 更直接：

```
0 2 * * 1 cd /path/to/njust-mentor-mirror && node fetch.js >> logs/update.log 2>&1 && node src/gen.js >> logs/update.log 2>&1 && ./deploy/publish.sh user@host:/srv/mentor-mirror/public >> logs/update.log 2>&1
```

### 在服务器上跑

目标形态是抓取、生成、发布都在服务器上执行，服务器只装 Node，不再需要本机参与。服务器侧已装 Node 22，逐步步骤、校验命令、nginx 配置、cron 与 systemd timer 两种定时写法、故障对照表见 `deploy/服务器部署说明.md`，同一份内容随交付包以 `DEPLOY.md` 提供。

交付两个压缩包，放在 `deploy/dist/`，已加入 `.gitignore`：

| 文件 | 用途 |
| --- | --- |
| `mentor-mirror-1.1.0.tar.gz` | 程序与脚本，110 KB，解压出 `njust-mentor-mirror/` |
| `mentor-mirror-1.1.0-node_modules-linux-x64.tar.gz` | 离线依赖，30 MB，含 glibc 与 musl 两套 libvips |

离线依赖包是这样产出的，Windows 上的 `node_modules` 不能直接搬到 Linux，`sharp` 的平台二进制是可选依赖：

```
npm install --ignore-scripts --no-audit --no-fund --os=linux --cpu=x64 --libc=glibc
```

定时触发用 `deploy/update.sh`，它串联抓取、生成、发布三步，日志写 `logs/update.log`，固定 `TZ=Asia/Shanghai`，发布目标由 `PUBLISH_TARGET` 指定。

### 不要用 GitHub Actions 做定期

工作流还留着，但只做手动触发、只出 artifact、不提交。仓库里不放产物，这是当前约定。

## 五、抓不到或对不上的时候

1. 看 `logs/update.log`，`fetch.js` 每一步都打印学院名、字节数、耗时。
2. 提示「挑战页没有下发服务端 Cookie」或「VM 主体取不到」，说明瑞数防护改版了，要改 `fetch.js` 里的挑战流程。
3. 提示「学院目录解析为空」，说明研究生院的目录页结构变了，改 `src/parse/directory.js`。
4. 提示「本次只有 N 个学院的名单，已有 M 个」，说明这次抓到的比已有产物少，脚本拒绝覆盖。确认是真实变化就加 `--force`。
5. 提示「照片 xxx：不认识的文件头，已跳过」，说明源站那张照片不是图片或格式不受支持，不产出照片文件，页面退回姓名首字。
6. 页面能开但列表为空，检查 `data/index.json` 与 `assets/detail.js` 是否发布到位，以及浏览器控制台里 `data/` 的请求状态码。

## 六、发布后的自检

四条请求都返回 200 就算正常：

```
curl -o /dev/null -w "%{http_code}\n" https://你的域名/
curl -o /dev/null -w "%{http_code}\n" https://你的域名/data/index.json
curl -o /dev/null -w "%{http_code}\n" "https://你的域名/data/roster.html?yxsh=101"
curl -o /dev/null -w "%{http_code}\n" https://你的域名/data/photo/52e539002e5221d3f3f2b09144a32dd6549cb16c.webp
```

详情页需要 JavaScript。用 `curl` 只能确认外壳与 JSON 都在，页面是否渲染正常要在浏览器里看：首页应列出 22 个学院，点学院名进名单页，点姓名进档案页，档案页顶部有「来源页面」「抓取时间」「页面更新日期」三项。
