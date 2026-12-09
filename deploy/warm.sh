#!/bin/sh
# 预热 EdgeOne 缓存：把站点目录下的每个文件当 URL 请求一遍，让边缘节点各存一份。
#
# 用法: ./deploy/warm.sh <站点目录> [边缘节点 IP...]
#   不给 IP 时按 DNS 解析结果请求，落到哪个节点就暖哪个；
#   给 IP 时用 --resolve 绕开 DNS，逐个节点分别暖。
#
# 环境变量:
#   WARM_BASE  站点地址，默认 https://njust-supervisor.njust.store
#   WARM_JOBS  并发数，默认 16（这台机器 32 并发会把 load 拉到 28）
#   WARM_LOG   明细日志（每条一行: 状态码 耗时 缓存状态 URL），默认不写
#
# 三点必须知道:
#   1. 请求带浏览器同款 Accept-Encoding。源站开了 gzip，响应有
#      Vary: Accept-Encoding，EdgeOne 按此分副本；不带编码暖的是另一份，浏览器不命中。
#   2. 只暖「当前解析到的节点」。本站 CNAME 到 EO，本机解析出几个边缘 IP 就只暖几个，
#      其它地区的节点仍然各自回源一次。
#   3. 发布之后跑这一步不能替换已缓存的旧内容。EO 给本站的 TTL 是 7 天
#      （cache-control: max-age=604800），同 URL 的旧副本还在有效期内，请求直接 HIT。
#      要更新必须先在 EO 侧刷新缓存，或让源站对会变的内容发更短的 TTL。
#
# 只读操作：除 $TMP 下的临时文件与 WARM_LOG 外不改任何东西。
set -eu

ROOT=${1:?用法: ./deploy/warm.sh <站点目录> [边缘节点 IP...]}
shift || true
ROOT=$(cd "$ROOT" && pwd)

BASE=${WARM_BASE:-https://njust-supervisor.njust.store}
BASE=${BASE%/}
HOST=$(printf '%s' "$BASE" | sed -e 's#^[a-zA-Z]*://##' -e 's#/.*##')
JOBS=${WARM_JOBS:-16}
LOG=${WARM_LOG:-}

TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT

# 目录里的文件就是全部 URL。顺序按“会随抓取变化”优先：页面与 JSON 先暖，
# 按内容哈希命名的图片后暖（内容变了就是新文件名，暖旧的没有意义）。
( cd "$ROOT" && find . -type f -printf '%P\n' ) >"$TMP/all"
{
  printf '%s\n' index.html index.json api.html browse.html data/roster.html data/profile.html
  grep -E '\.(html|json|js|css)$' "$TMP/all" || true
  grep -Ev '\.(html|json|js|css)$' "$TMP/all" || true
} | awk '!seen[$0]++' | while IFS= read -r p; do
  if [ -f "$ROOT/$p" ]; then printf '%s\n' "$p"; fi
done >"$TMP/urls"

TOTAL=$(wc -l <"$TMP/urls")
printf '站点 %s\n目录 %s\n待暖 %d 条，并发 %d\n' "$BASE" "$ROOT" "$TOTAL" "$JOBS"

# 每个节点一份明细。generate_worker 把节点地址烘焙进单条请求的脚本，
# xargs 只负责并发跑，避免把 --resolve 参数拼进 shell 字符串。
#
# Accept-Encoding 必须与浏览器一致：源站开了 gzip，响应带 Vary: Accept-Encoding，
# EdgeOne 据此分副本。发不带编码的请求暖出来的是另一份副本，浏览器仍然不命中。
generate_worker() {
  node=$1
  label=$2
  res=""
  [ -n "$node" ] && res="--resolve $HOST:443:$node "
  cat >"$TMP/one-$label.sh" <<EOF
#!/bin/sh
if r=\$(curl -sS -o /dev/null -m 60 $res-H 'Accept-Encoding: gzip, deflate, br' \\
  -w '%{http_code}\t%{time_total}\t%header{eo-cache-status}\t' "$BASE/\$1" 2>/dev/null); then
  :
else
  r='000\t0\t'
fi
printf '%s%s\n' "\$r" "\$1" >>"$TMP/hit-$label"
EOF
  chmod +x "$TMP/one-$label.sh"
}

warm_node() {
  node=$1
  label=$2
  name=$3
  generate_worker "$node" "$label"
  : >"$TMP/hit-$label"
  start=$(date +%s)
  xargs -a "$TMP/urls" -d '\n' -n 1 -P "$JOBS" "$TMP/one-$label.sh"
  dur=$(($(date +%s) - start))

  printf '\n节点 %s  用时 %ds\n' "$name" "$dur"
  awk -F'\t' '
    { n++; t+=$2; code[$1]++; cache[$3]++ }
    END {
      printf "  请求 %d 条，累计等待 %.0fs，平均 %.2fs\n", n, t, (n ? t / n : 0)
      printf "  状态码:"
      for (k in code) printf " %s=%d", k, code[k]
      printf "\n  缓存  :"
      for (k in cache) printf " %s=%d", (k == "" ? "无头" : k), cache[k]
      printf "\n"
    }' "$TMP/hit-$label"
}

# 复核：每个节点抽若干条重打一次，看第一次的 MISS 有没有真的落到缓存里。
verify_node() {
  node=$1
  res=""
  [ -n "$node" ] && res="--resolve $HOST:443:$node "
  step=$((TOTAL / 12))
  [ "$step" -lt 1 ] && step=1
  awk -v s="$step" 'NR == 1 || NR % s == 0' "$TMP/urls" | head -12 >"$TMP/sample"
  hit=0
  miss=0
  while IFS= read -r p; do
    st=$(curl -sS -o /dev/null -m 60 $res -H 'Accept-Encoding: gzip, deflate, br' \
      -w '%header{eo-cache-status}' "$BASE/$p" 2>/dev/null || true)
    case $st in
      HIT*) hit=$((hit + 1)) ;;
      *) miss=$((miss + 1)) ;;
    esac
  done <"$TMP/sample"
  printf '  复核 %d 条：命中 %d，未命中 %d\n' "$((hit + miss))" "$hit" "$miss"
}

if [ "$#" -eq 0 ]; then
  warm_node "" dns "DNS（按解析结果）"
  verify_node ""
else
  for n in "$@"; do
    warm_node "$n" "$(printf '%s' "$n" | tr '.' '_')" "$n"
    verify_node "$n"
  done
fi

if [ -n "$LOG" ]; then
  cat "$TMP"/hit-* >"$LOG"
  printf '\n明细已写入 %s（%d 行）\n' "$LOG" "$(wc -l <"$LOG")"
fi
