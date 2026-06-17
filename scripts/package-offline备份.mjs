import { cpSync, mkdirSync, rmSync, writeFileSync, chmodSync, existsSync } from "node:fs";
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
exec "$ROOT/node/bin/node" node_modules/tsx/dist/cli.mjs server/index.ts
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
"%~dp0node\\node.exe" node_modules\\tsx\\dist\\cli.mjs server\\index.ts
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
      "  详细说明见源码 scripts/PACKAGE.md",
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

async function main() {
  const platformKey = detectPlatform();
  const releaseName = `amm-offline-${platformKey}`;
  const releaseDir = path.join(rootDir, "release", releaseName);
  const appDir = path.join(releaseDir, "app");
  const runtimeDir = path.join(releaseDir, ".runtime-cache");

  console.log("构建前端...");
  execSync("npm run build", { cwd: rootDir, stdio: "inherit" });

  rmSync(releaseDir, { recursive: true, force: true });
  mkdirSync(appDir, { recursive: true });

  cpSync(path.join(rootDir, "dist"), path.join(appDir, "dist"), { recursive: true });
  cpSync(path.join(rootDir, "server"), path.join(appDir, "server"), { recursive: true });
  cpSync(path.join(rootDir, ".env.example"), path.join(appDir, ".env.example"));
  cpSync(path.join(rootDir, "scripts/server-package.json"), path.join(appDir, "package.json"));

  const oracleClientSrc = path.join(rootDir, "oracle_client");
  if (existsSync(oracleClientSrc)) {
    console.log("打包 Oracle Instant Client...");
    cpSync(oracleClientSrc, path.join(appDir, "oracle_client"), { recursive: true });
  }

  console.log("安装后端依赖...");
  execSync("npm install --omit=dev", { cwd: appDir, stdio: "inherit" });

  const extractedNodeDir = await extractNodeRuntime(platformKey, runtimeDir);
  installNodeRuntime(platformKey, extractedNodeDir, releaseDir);
  writeStartScripts(releaseDir, platformKey);
  writeReadme(releaseDir, platformKey);
  rmSync(runtimeDir, { recursive: true, force: true });

  console.log("");
  console.log(`离线包已生成: ${releaseDir}`);
  console.log("拷到目标机后执行 ./start.sh，无需 npm。");
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
