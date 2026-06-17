# Docker 打 Linux 包

Mac / Windows 上为 Linux 服务器打离线包时使用。完整命令表见 **[../PACKAGE.md](../PACKAGE.md)**。

## 快速命令

```bash
# 打 Linux 离线目录
npm run package:offline:linux:docker

# 打 Linux 压缩包（推荐上传服务器）
npm run package:offline:linux:docker -- --tar
```

产物：`release/amm-offline-linux-x64/` 或 `release/amm-offline-linux-x64.tar.gz`

## 前置条件

- 已安装 [Docker Desktop](https://www.docker.com/products/docker-desktop/) 且 Docker 正在运行

## 可选参数

```bash
bash scripts/package-offline-docker.sh --help

# 使用自定义 Dockerfile 镜像
npm run package:offline:linux:docker -- --packager-image --tar
```

## 部署

```bash
tar -xzf amm-offline-linux-x64.tar.gz
cd amm-offline-linux-x64
cp app/.env.example app/.env
./start.sh
```

访问：http://\<服务器IP\>:3001
