#!/usr/bin/env bash
# 把浏览页与镜像产物发布到站点目录。
#
# 用法：
#   ./deploy/publish.sh user@host:/srv/mentor-mirror/public
#   ./deploy/publish.sh /srv/mentor-mirror/public            # 目标在本机
#   ./deploy/publish.sh user@host:/srv/... --dry-run         # 只报体积
#
# 只发布 index.html、api.html、browse.html、assets/、data/ 五项：代码、原始页面、日志都留在本地。
# 目标目录会被整体替换，服务器上不会残留上一次抓取的孤儿文件。
#
# 传输方式按环境自动选择：
#   1. 目标是远端且本机有 rsync —— rsync -az --delete，只传变化的文件。
#   2. 其余情况       —— tar 打包后走 ssh（或本机 bash）解到临时目录，
#                        再整体换过去。全量传输，不做增量。
set -euo pipefail

usage() {
  cat >&2 <<'EOF'
用法：publish.sh <目标> [--dry-run]

  目标   user@host:/绝对路径   发布到远端，经 ssh
         /绝对路径            发布到本机目录
  --dry-run   只统计体积并打印计划，不传输
EOF
}

TARGET=""
DRY=0
for arg in "$@"; do
  case "$arg" in
    --dry-run) DRY=1 ;;
    -h|--help) usage; exit 0 ;;
    -*) echo "未知参数：$arg" >&2; usage; exit 2 ;;
    *) 
      if [ -n "$TARGET" ]; then echo "只接受一个目标" >&2; usage; exit 2; fi
      TARGET="$arg"
      ;;
  esac
done

if [ -z "$TARGET" ]; then usage; exit 2; fi

ROOT="$(cd "$(dirname "$0")/.." && pwd)"

if [ ! -f "$ROOT/index.html" ] || [ ! -f "$ROOT/api.html" ]; then
  echo "缺少 $ROOT/index.html 或 $ROOT/api.html" >&2
  exit 1
fi
if [ ! -f "$ROOT/data/index.json" ]; then
  echo "缺少 $ROOT/data/index.json，先生成产物" >&2
  exit 1
fi
if [ ! -f "$ROOT/assets/detail.js" ] || [ ! -f "$ROOT/assets/site.css" ]; then
  echo "缺少 $ROOT/assets 下的样式或渲染脚本，先生成产物" >&2
  exit 1
fi

# 远端判定：含冒号且不是 Windows 盘符（C:/ 这种）。
REMOTE=0
if [[ "$TARGET" =~ ^[A-Za-z]:[\\/] || "$TARGET" != *:* ]]; then
  REMOTE=0
else
  REMOTE=1
fi

if [ "$REMOTE" = 1 ]; then
  HOST="${TARGET%%:*}"
  DIR="${TARGET#*:}"
  if [ -z "$HOST" ] || [ -z "$DIR" ]; then
    echo "目标格式应为 user@host:/绝对路径，收到：$TARGET" >&2
    exit 2
  fi
else
  DIR="$TARGET"
  if [ ! -d "$DIR" ]; then
    if [ "$DRY" = 1 ]; then
      echo "目标目录不存在（正式发布会创建）：$DIR" >&2
    else
      mkdir -p "$DIR"
    fi
  fi
fi

# 真实字节数。du 不带 --apparent-size 时按磁盘簇统计，七千个小文件会多报近 20 MB。
SIZE="$(du -shc --apparent-size "$ROOT/index.html" "$ROOT/api.html" "$ROOT/browse.html" "$ROOT/assets" "$ROOT/data" 2>/dev/null | tail -1 | cut -f1 || true)"
[ -n "${SIZE:-}" ] || SIZE="未知"

FILES="$(find "$ROOT/data" "$ROOT/assets" -type f 2>/dev/null | wc -l | tr -d ' ')"
echo "发布目标：$TARGET"
echo "产物体积：$SIZE，data/ 与 assets/ 下共 $FILES 个文件"

if [ "$DRY" = 1 ]; then
  if [ "$REMOTE" = 1 ] && command -v rsync >/dev/null 2>&1; then
    echo "将用 rsync 增量发布（本机有 rsync）"
  else
    echo "将用 tar 全量发布（本机无 rsync 或目标在本机）"
  fi
  echo "dry-run：未传输"
  exit 0
fi

# 路径 1：远端 + rsync，只传变化的文件。
if [ "$REMOTE" = 1 ] && command -v rsync >/dev/null 2>&1; then
  echo "同步页面与静态资源"
  rsync -az "$ROOT/index.html" "$ROOT/api.html" "$ROOT/browse.html" "$HOST:$DIR/"
  # 不带末尾斜杠：让 assets 与 data 目录整体落在目标目录下。
  rsync -az --delete --exclude '.*' "$ROOT/assets" "$HOST:$DIR/"
  echo "同步产物"
  rsync -az --delete --info=progress2 --exclude '.*' "$ROOT/data" "$HOST:$DIR/"
  echo "完成"
  exit 0
fi

# 路径 2：tar 直传。先解到同级隐藏目录，再整体换过去，缩短站点不可用的窗口。
#
# 目标目录里不属于本站产物的文件会被保留。站点目录可能由面板生成，自带 404.html、
# .well-known 之类的文件（例：AcePanel 的站点根目录），整体替换会把它们一起删掉。
# 本站产物固定是 index.html、api.html、browse.html、assets、data 五项，其余原样搬回。
PARENT="$(dirname "$DIR")"
BASE="$(basename "$DIR")"
INCOMING="$PARENT/.$BASE.incoming"
OLD="$PARENT/.$BASE.old"
KEEP="$PARENT/.$BASE.keep"

if [ "$REMOTE" = 1 ]; then
  RUN=(ssh "$HOST")
  echo "未找到 rsync，改用 tar 经 ssh 全量传输（$SIZE）"
else
  RUN=(bash -c)
  echo "未找到 rsync 或目标在本机，改用 tar 全量发布（$SIZE）"
fi

SCRIPT="set -e
mkdir -p '$PARENT'
rm -rf '$INCOMING' '$OLD' '$KEEP'
mkdir -p '$INCOMING'
tar -xzf - -C '$INCOMING'
if [ -e '$DIR' ]; then
  mv '$DIR' '$OLD'
  mkdir -p '$KEEP'
  for e in '$OLD'/* '$OLD'/.[!.]*; do
    [ -e \"\$e\" ] || continue
    b=\$(basename \"\$e\")
    case \"\$b\" in index.html|api.html|browse.html|assets|data) continue ;; esac
    cp -a \"\$e\" '$KEEP'/
  done
fi
mv '$INCOMING' '$DIR'
if [ -d '$KEEP' ]; then
  for e in '$KEEP'/* '$KEEP'/.[!.]*; do
    [ -e \"\$e\" ] || continue
    b=\$(basename \"\$e\")
    if [ ! -e '$DIR'/\"\$b\" ]; then cp -a \"\$e\" '$DIR'/; fi
  done
fi
rm -rf '$OLD' '$KEEP'
echo 已落盘：'$DIR'"

tar -C "$ROOT" -czf - index.html api.html browse.html assets data | "${RUN[@]}" "$SCRIPT"

echo "完成"
