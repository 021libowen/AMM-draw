import { cpSync, mkdirSync, rmSync, writeFileSync, chmodSync, existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { execSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createWriteStream } from "node:fs";
import { pipeline } from "node:stream/promises";
import { Readable } from "node:stream";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const NODE_VERSION = process.env.AMM_NODE_VERSION ?? process.version.slice(1);

const platformMap = {
  "linux-x64": {
    archive: `node-v${NODE_VERSION}-linux-x64.tar.xz`,
    topLevel: `node-v${NODE_VERSION}-linux-x64`
  },
  "darwin-arm64": {
    archive: `node-v${NODE_VERSION}-darwin-arm64.tar.xz`,
    topLevel: `node-v${NODE_VERSION}-darwin-arm64`
  },
  "darwin-x64": {
    archive: `node-v${NODE_VERSION}-darwin-x64.tar.xz`,
    topLevel: `node-v${NODE_VERSION}-darwin-x64`
  },
  "win-x64": {
    archive: `node-v${NODE_VERSION}-win-x64.zip`,
    topLevel: `node-v${NODE_VERSION}-win-x64`
  }
};

function detectPlatform() {
  if (process.env.AMM_TARGET_PLATFORM) {
    return process.env.AMM_TARGET_PLATFORM;
  }
  if (process.platform === "linux" && process.arch === "x64") return "linux-x64";
  if (process.platform === "darwin" && process.arch === "arm64") return "darwin-arm64";
  if (process.platform === "darwin" && process.arch === "x64") return "darwin-x64";
  if (process.platform === "win32" && process.arch === "x64") return "win-x64";
  throw new Error(`无法自动识别打包平台: ${process.platform}-${process.arch}，请设置 AMM_TARGET_PLATFORM`);
}

async function downloadFile(url, destination) {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`下载失败: ${url} (${response.status})`);
  }
  await pipeline(Readable.fromWeb(response.body), createWriteStream(destination));
}

/** 检查已有 node 目录的版本是否匹配 */
function getInstalledNodeVersion(releaseDir, platformKey) {
  try {
    const nodeBin = platformKey === "win-x64"
      ? path.join(releaseDir, "node", "node.exe")
      : path.join(releaseDir, "node", "bin", "node");
    if (!existsSync(nodeBin)) return null;
    const output = execSync(`"${nodeBin}" --version`, { encoding: "utf8" }).trim();
    return output.slice(1); // 去掉 "v"
  } catch {
    return null;
  }
}

async function extractNodeRuntime(platformKey, runtimeDir) {
  const spec = platformMap[platformKey];
  if (!spec) {
    throw new Error(`不支持的平台: ${platformKey}`);
  }

  mkdirSync(runtimeDir, { recursive: true });
  const url = `https://nodejs.org/dist/v${NODE_VERSION}/${spec.archive}`;
  const archivePath = path.join(runtimeDir, spec.archive);

  console.log(`下载 Node.js ${NODE_VERSION} (${platformKey})...`);
  await downloadFile(url, archivePath);

  if (spec.archive.endsWith(".tar.xz")) {
    execSync(`tar -xJf "${archivePath}" -C "${runtimeDir}"`, { stdio: "inherit" });
  } else {
    execSync(
      `powershell -NoProfile -Command "Expand-Archive -Path '${archivePath}' -DestinationPath '${runtimeDir}' -Force"`,
      { stdio: "inherit" }
    );
  }

  return path.join(runtimeDir, spec.topLevel);
}

function installNodeRuntime(platformKey, extractedNodeDir, releaseDir) {
  mkdirSync(path.join(releaseDir, "node"), { recursive: true });

  if (platformKey === "win-x64") {
    cpSync(extractedNodeDir, path.join(releaseDir, "node"), { recursive: true });
    return;
  }

  for (const entry of ["bin", "lib", "include"]) {
    const source = path.join(extractedNodeDir, entry);
    cpSync(source, path.join(releaseDir, "node", entry), { recursive: true });
  }
  chmodSync(path.join(releaseDir, "node", "bin", "node"), 0o755);
}

function writeStartScripts(releaseDir, platformKey) {
  writeFileSync(
    path.join(releaseDir, "start.sh"),
    `#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")" && pwd)"
cd "$ROOT/app"
export NODE_ENV=production
exec "$ROOT/node/bin/node" server/index.js
`,
    { mode: 0o755 }
  );

  if (platformKey === "win-x64") {
    writeFileSync(
      path.join(releaseDir, "start.bat"),
      `@echo off
setlocal
cd /d "%~dp0app"
set NODE_ENV=production
"%~dp0node\\node.exe" server/index.js
`,
      "utf8"
    );
  }
}

function writeReadme(releaseDir, platformKey) {
  writeFileSync(
    path.join(releaseDir, "README.txt"),
    [
      "AMM 离线部署包（目标机无需安装 Node / npm）",
      "",
      `目标平台: ${platformKey}`,
      "",
      "一、部署步骤",
      "1. 把整个目录拷到目标机器",
      "2. 复制 app/.env.example 为 app/.env，并填写:",
      "   AMM_DATA_BASE=数据文件根路径",
      "   AMM_SQLCIPHER_KEY=数据库密钥",
      "   ORA_USER=Oracle用户名",
      "   ORA_PASSWORD=Oracle密码",
      "   ORA_CONNECT_STRING=host:port/service",
      "   ORA_CLIENT_DIR=Oracle Instant Client路径（可选）",
      "   PORT=3001",
      "3. Linux/macOS: ./start.sh",
      "   Windows: start.bat",
      "4. 浏览器访问: http://<服务器IP>:3001",
      "",
      "二、说明",
      "- 已内置 Node 运行时和后端依赖，目标机不需要 npm",
      "- 前后端同一个进程提供，不需要 Tomcat",
      "- 数据全部从 Oracle 数据库和 DB 文件读取，无需本地 storage 目录",
      "",
      "三、各环境打包 npm 命令（在项目源码目录执行）",
      "",
      "  Mac (Apple 芯片):  npm run package:offline",
      "  Mac (Intel):       AMM_TARGET_PLATFORM=darwin-x64 npm run package:offline",
      "  Linux 本机:        npm run package:offline:linux -- --tar",
      "  Mac 打 Linux 包: npm run package:offline:linux:docker -- --tar  (需 Docker)",
      "  Windows 本机:    npm run package:offline:windows -- --zip",
      "",
      "四、程序更新",
      "  仅改前端: 覆盖 app/dist/ 后重启",
      "  改后端/依赖: 重新打离线包并整包替换",
      "",
      "五、本地开发",
      "  npm run dev          开发模式",
      "  npm run build && npm start   本机生产试运行"
    ].join("\n"),
    "utf8"
  );
}

/** 检查 app/package.json 依赖是否与 server-package.json 一致 */
function depsChanged(appDir) {
  const target = path.join(rootDir, "scripts/server-package.json");
  const installed = path.join(appDir, "package.json");
  if (!existsSync(installed) || !existsSync(path.join(appDir, "node_modules"))) {
    return true;
  }
  try {
    const a = JSON.stringify(JSON.parse(readFileSync(target, "utf8")).dependencies);
    const b = JSON.stringify(JSON.parse(readFileSync(installed, "utf8")).dependencies);
    return a !== b;
  } catch {
    return true;
  }
}

async function main() {
  const platformKey = detectPlatform();
  const releaseName = `amm-offline-${platformKey}`;
  const releaseDir = path.join(rootDir, "release", releaseName);
  const appDir = path.join(releaseDir, "app");
  const runtimeDir = path.join(releaseDir, ".runtime-cache");

  mkdirSync(appDir, { recursive: true });

  // 1. 前端构建（每次都重新构建）
  console.log("构建前端...");
  execSync("npm run build", { cwd: rootDir, stdio: "inherit" });

  // 2. 编译服务端 TypeScript -> JavaScript
  console.log("编译服务端...");
  const distServerDir = path.join(rootDir, "dist-server");
  rmSync(distServerDir, { recursive: true, force: true });
  execSync("npx tsc -p tsconfig.server.json", { cwd: rootDir, stdio: "inherit" });

  // 3. 更新代码文件（每次都覆盖）
  cpSync(path.join(rootDir, "dist"), path.join(appDir, "dist"), { recursive: true });
  cpSync(distServerDir, path.join(appDir, "server"), { recursive: true });
  cpSync(path.join(rootDir, ".env.example"), path.join(appDir, ".env.example"));

  // 3. 依赖：只在 server-package.json 变化或 node_modules 不存在时重新安装
  if (depsChanged(appDir)) {
    console.log("依赖有变化，重新安装...");
    cpSync(path.join(rootDir, "scripts/server-package.json"), path.join(appDir, "package.json"));
    execSync("npm install --omit=dev", { cwd: appDir, stdio: "inherit" });
  } else {
    console.log("依赖无变化，跳过 npm install。");
  }

  // 4. Oracle Instant Client：已存在则跳过
  const oracleClientSrc = path.join(rootDir, "oracle_client");
  const oracleClientDst = path.join(appDir, "oracle_client");
  if (existsSync(oracleClientSrc)) {
    if (!existsSync(oracleClientDst)) {
      console.log("打包 Oracle Instant Client...");
      cpSync(oracleClientSrc, oracleClientDst, { recursive: true });
    } else {
      console.log("Oracle Instant Client 已存在，跳过。");
    }
  }

  // 5. Node 运行时：版本匹配则跳过下载
  const installedVersion = getInstalledNodeVersion(releaseDir, platformKey);
  if (installedVersion === NODE_VERSION) {
    console.log(`Node.js ${NODE_VERSION} 已存在，跳过下载。`);
  } else {
    console.log(`Node.js 版本不匹配（已有: ${installedVersion ?? "无"}，需要: ${NODE_VERSION}），重新下载...`);
    rmSync(path.join(releaseDir, "node"), { recursive: true, force: true });
    const extractedNodeDir = await extractNodeRuntime(platformKey, runtimeDir);
    installNodeRuntime(platformKey, extractedNodeDir, releaseDir);
    rmSync(runtimeDir, { recursive: true, force: true });
  }

  writeStartScripts(releaseDir, platformKey);
  writeReadme(releaseDir, platformKey);

  console.log("");
  console.log(`离线包已生成: ${releaseDir}`);
  console.log("拷到目标机后执行 start.bat，无需 npm。");
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
