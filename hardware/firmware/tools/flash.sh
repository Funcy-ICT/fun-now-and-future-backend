#!/bin/bash
# ノードの番号を指定して、コンパイルして書き込む。
#   tools/flash.sh <番号> [ポート]
# 番号ごとの設定は fnaf_node/config.h の NODE_SELECT の分岐にある。
# PSRAM が無いボードでは FQBN=esp32:esp32:XIAO_ESP32S3 を付けて実行する。
set -euo pipefail

usage() {
  cat >&2 <<'USAGE'
使い方: tools/flash.sh <番号> [ポート]
  1: 食堂①  2: 食堂②  3: バス停①  4: バス停②
ポートは、ボードを1台だけつないでいるときは省略できる
USAGE
  exit 1
}

[ $# -ge 1 ] && [ $# -le 2 ] || usage
case "$1" in
  1) name="食堂①" ;;
  2) name="食堂②" ;;
  3) name="バス停①" ;;
  4) name="バス停②" ;;
  *) usage ;;
esac
node="$1"

sketch="$(cd "$(dirname "$0")/.." && pwd)/fnaf_node"
fqbn="${FQBN:-esp32:esp32:XIAO_ESP32S3:PSRAM=opi}"

if [ ! -f "$sketch/config.h" ]; then
  echo "fnaf_node/config.h が無い。config.example.h をコピーして値を書く" >&2
  exit 1
fi
# 番号に対応していない古い config.h だと、番号が無視されて別の役割が書き込まれるので止める
if ! grep -q '^#ifndef NODE_SELECT' "$sketch/config.h"; then
  echo "fnaf_node/config.h が古い。config.example.h の NODE_SELECT の部分を写す" >&2
  exit 1
fi

if [ $# -eq 2 ]; then
  port="$2"
else
  shopt -s nullglob
  ports=(/dev/cu.usbmodem* /dev/ttyACM*)
  if [ ${#ports[@]} -eq 0 ]; then
    echo "ボードが見つからない。USB の接続を確かめる" >&2
    exit 1
  elif [ ${#ports[@]} -gt 1 ]; then
    echo "ボードが複数つながっている。ポートを指定する:" >&2
    printf '  tools/flash.sh %s %s\n' "$node" "${ports[0]}" >&2
    printf '  つながっているポート: %s\n' "${ports[*]}" >&2
    exit 1
  fi
  port="${ports[0]}"
fi

echo "${name}（${node}）を ${port} に書き込む"
# ビルドの置き場所を番号ごとに分け、2回目からは変えた分だけコンパイルする
arduino-cli compile --upload -p "$port" -b "$fqbn" \
  --build-property "compiler.cpp.extra_flags=-DNODE_SELECT=$node" \
  --build-path "${TMPDIR:-/tmp}/fnaf_node_build_$node" \
  "$sketch"
echo "書き込んだ。ログを見る: arduino-cli monitor -p $port -c baudrate=115200"
