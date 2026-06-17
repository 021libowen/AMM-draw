#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PLATFORM="${AMM_TARGET_PLATFORM:-linux-x64}"
IMAGE="${AMM_DOCKER_IMAGE:-node:20-bookworm}"
USE_CUSTOM_IMAGE=false
CREATE_TAR=false

usage() {
  cat <<'EOF'
用法: scripts/package-offline-docker.sh [选项]

在 Docker 容器内构建 AMM 离线部署包（适合在 Mac/Windows 上为 Linux 服务器打包）。

选项:
  --platform <name>   目标平台，默认 linux-x64
                      可选: linux-x64
  --image <ref>       Docker 镜像，默认 node:20-bookworm
  --packager-image    使用 scripts/docker/Dockerfile.packager 构建的镜像
  --tar               额外生成 release/amm-offline-<platform>.tar.gz
  -h, --help          显示帮助

环境变量:
  AMM_TARGET_PLATFORM  同 --platform
  AMM_DOCKER_IMAGE     同 --image

示例:
  npm run package:offline:docker
  npm run package:offline:docker -- --tar
  AMM_TARGET_PLATFORM=linux-x64 npm run package:offline:docker

产物目录:
  release/amm-offline-<platform>/

目标机部署:
  1. 解压/复制整个 amm-offline-<platform> 目录到服务器
  2. 配置 app/.env
  3. ./start.sh
  4. 访问 http://<host>:3001
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --platform)
      PLATFORM="$2"
      shift 2
      ;;
    --image)
      IMAGE="$2"
      shift 2
      ;;
    --packager-image)
      USE_CUSTOM_IMAGE=true
      shift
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

if ! command -v docker >/dev/null 2>&1; then
  echo "错误: 未找到 docker，请先安装 Docker Desktop 或 Docker Engine。" >&2
  exit 1
fi

RELEASE_NAME="amm-offline-${PLATFORM}"
RELEASE_DIR="${ROOT}/release/${RELEASE_NAME}"

if [[ "$USE_CUSTOM_IMAGE" == true ]]; then
  IMAGE="amm-offline-packager:local"
  echo "构建打包镜像 ${IMAGE} ..."
  docker build -f "${ROOT}/scripts/docker/Dockerfile.packager" -t "${IMAGE}" "${ROOT}"
fi

echo "平台: ${PLATFORM}"
echo "镜像: ${IMAGE}"
echo "项目: ${ROOT}"
echo ""

docker run --rm \
  -v "${ROOT}:/src" \
  -w /src \
  -e AMM_TARGET_PLATFORM="${PLATFORM}" \
  "${IMAGE}" \
  bash -lc '
    set -euo pipefail
    if ! command -v tar >/dev/null 2>&1; then
      apt-get update -qq
      apt-get install -y -qq python3 make g++ ca-certificates tar xz-utils
    else
      apt-get update -qq
      apt-get install -y -qq python3 make g++ ca-certificates xz-utils || true
    fi
    npm ci
    npm run package:offline
  '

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

上传到 Linux 服务器后:
  cd ${RELEASE_NAME}
  cp app/.env.example app/.env    # 编辑 ZIP 路径和密钥
  ./start.sh

浏览器访问: http://<服务器IP>:3001
EOF
