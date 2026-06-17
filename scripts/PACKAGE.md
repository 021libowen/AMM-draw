# AMM 打包命令说明

在项目根目录执行。打包机需要 **Node.js 20+** 和 **npm**；**目标部署机不需要 npm**。

## 离线部署包（推荐）

目标机解压后运行 `start.sh` / `start.bat`，访问 `http://<host>:3001`。

| 打包环境 | npm 命令 | 产物 |
|----------|----------|------|
| **Mac（Apple 芯片）** | `npm run package:offline` | `release/amm-offline-darwin-arm64/` |
| **Mac（Intel）** | `AMM_TARGET_PLATFORM=darwin-x64 npm run package:offline` | `release/amm-offline-darwin-x64/` |
| **Linux 本机** | `npm run package:offline:linux -- --tar` | `release/amm-offline-linux-x64.tar.gz` |
| **Mac → Linux** | `npm run package:offline:linux:docker -- --tar` | `release/amm-offline-linux-x64.tar.gz` |
| **Windows 本机** | `npm run package:offline:windows -- --zip` | `release/amm-offline-win-x64.zip` |

### Mac（Apple 芯片）

```bash
npm ci
npm run package:offline
# 产物: release/amm-offline-darwin-arm64/
```

### Mac（Intel）

```bash
npm ci
AMM_TARGET_PLATFORM=darwin-x64 npm run package:offline
# 产物: release/amm-offline-darwin-x64/
```

### Linux 本机

```bash
npm ci
npm run package:offline:linux -- --tar
# 产物: release/amm-offline-linux-x64.tar.gz
```

### Mac 上打 Linux 包（需安装 Docker Desktop）

```bash
npm run package:offline:linux:docker -- --tar
# 或旧别名: npm run package:offline:docker -- --tar
# 产物: release/amm-offline-linux-x64.tar.gz
```

### Windows 本机（CMD）

```cmd
npm ci
npm run package:offline:windows -- --zip
REM 产物: release\amm-offline-win-x64.zip
```

### Windows 本机（PowerShell）

```powershell
npm ci
pwsh scripts/package-offline-windows.ps1 -Zip
```

---

## 本地开发 / 调试

| 用途 | 命令 |
|------|------|
| 开发模式（前后端热更新） | `npm run dev` |
| 仅编译前端 | `npm run build` |
| 本机生产模式试运行 | `npm run build && npm start` |
| 类型检查 | `npm run typecheck` |

开发时前端 `5173`，API `3001`（Vite 代理 `/api`）。  
`npm start` 后前后端同在 `3001`。

---

## 其他打包方式

| 用途 | 命令 | 说明 |
|------|------|------|
| 单机部署包（目标机需 npm） | `npm run package:release` | 不含内置 Node，已不推荐 |
| Tomcat 静态 + Node API 分离 | `npm run package:tomcat` | 需 Tomcat + 单独起 Node |

---

## 部署（目标机）

### Linux / Mac 离线包

```bash
# 若為 tar.gz 先解压
tar -xzf amm-offline-linux-x64.tar.gz
cd amm-offline-linux-x64

cp app/.env.example app/.env   # 填写 AMM_DATA_SOURCE、AMM_SQLCIPHER_KEY
./start.sh
# 浏览器: http://<IP>:3001
```

### Windows 离线包

1. 解压 `amm-offline-win-x64.zip`
2. 复制 `app\.env.example` → `app\.env`
3. 运行 `start.bat`
4. 浏览器打开 http://localhost:3001

---

## 平台对照（不能混用）

| 产物目录 | 可部署到 |
|----------|----------|
| `amm-offline-darwin-arm64` | Mac M 系列 |
| `amm-offline-darwin-x64` | Mac Intel |
| `amm-offline-linux-x64` | Linux x86_64 |
| `amm-offline-win-x64` | Windows 64 位 |

---

## 程序更新

| 改动范围 | 更新方式 |
|----------|----------|
| 仅前端（`src/`） | 本机 `npm run build`，覆盖目标机 `app/dist/`，重启 |
| 后端（`server/`）或依赖 | 重新打对应平台离线包，整包替换 |

---

## 相关脚本

| 文件 | 用途 |
|------|------|
| `scripts/package-offline.mjs` | 核心离线打包 |
| `scripts/package-offline-linux.sh` | Linux 本机 + `--tar` |
| `scripts/package-offline-docker.sh` | Docker 打 Linux 包 |
| `scripts/package-offline-windows.bat` | Windows CMD + `--zip` |
| `scripts/package-offline-windows.ps1` | Windows PowerShell |
