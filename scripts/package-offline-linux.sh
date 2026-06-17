#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PLATFORM="${AMM_TARGET_PLATFORM:-linux-x64}"
CREATE_TAR=false

usage() {
  cat <<'EOF'
用法: scripts/package-offline-linux.sh [选项]

在 Linux 本机打出离线部署包（目标机同样为 Linux，无需 npm）。

选项:
  --platform <name>   目标平台，默认 linux-x64
  --tar               额外生成 release/amm-offline-<platform>.tar.gz
  -h, --help          显示帮助

示例:
  npm run package:offline:linux
  npm run package:offline:linux -- --tar

Mac/Windows 上为 Linux 打包请用:
  npm run package:offline:linux:docker -- --tar
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --platform)
      PLATFORM="$2"
      shift 2
      ;;
    --tar)
      CREATE_TAR=true
      shift
      ;;
    -h | --help)
      usage
      exit 0
      ;;
    *)
      echo "未知参数: $1" >&2
      usage >&2
      exit 1
      ;;
  esac
done

if [[ "$(uname -s)" != "Linux" ]]; then
  echo "当前系统不是 Linux，无法本机打 Linux 包。" >&2
  echo "如在 Mac 上打包，请执行: npm run package:offline:linux:docker -- --tar" >&2
  exit 1
fi

if [[ "$PLATFORM" != "linux-x64" ]]; then
  echo "警告: 当前仅验证 linux-x64，实际架构: $(uname -m)" >&2
fi

RELEASE_NAME="amm-offline-${PLATFORM}"
RELEASE_DIR="${ROOT}/release/${RELEASE_NAME}"

echo "平台: ${PLATFORM}"
echo "项目: ${ROOT}"
echo ""

cd "${ROOT}"
export AMM_TARGET_PLATFORM="${PLATFORM}"
npm ci
npm run package:offline

if [[ ! -d "$RELEASE_DIR" ]]; then
  echo "错误: 未找到产物目录 ${RELEASE_DIR}" >&2
  exit 1
fi

if [[ "$CREATE_TAR" == true ]]; then
  TAR_PATH="${ROOT}/release/${RELEASE_NAME}.tar.gz"
  echo ""
  echo "生成压缩包: ${TAR_PATH}"
  tar -czf "${TAR_PATH}" -C "${ROOT}/release" "${RELEASE_NAME}"
fi

cat <<EOF

打包完成。

目录: ${RELEASE_DIR}
$( [[ "$CREATE_TAR" == true ]] && echo "压缩包: ${ROOT}/release/${RELEASE_NAME}.tar.gz" )

部署:
  cd ${RELEASE_NAME}
  cp app/.env.example app/.env
  ./start.sh

访问: http://<服务器IP>:3001
EOF
