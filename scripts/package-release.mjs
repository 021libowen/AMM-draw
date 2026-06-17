import { cpSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const releaseDir = path.join(rootDir, "release", "amm-standalone");

rmSync(releaseDir, { recursive: true, force: true });
mkdirSync(releaseDir, { recursive: true });

const copyEntries = [
  "dist",
  "server",
  "storage",
  "package.json",
  "package-lock.json",
  "tsconfig.json",
  ".env.example"
];

for (const entry of copyEntries) {
  cpSync(path.join(rootDir, entry), path.join(releaseDir, entry), { recursive: true });
}

writeFileSync(
  path.join(releaseDir, "README.txt"),
  [
    "AMM 单机部署包",
    "",
    "1. 安装 Node.js 20+",
    "2. 在本目录执行: npm ci --omit=dev",
    "3. 复制 .env.example 为 .env，配置 AMM_DATA_SOURCE / AMM_SQLCIPHER_KEY",
    "4. 启动: npm start",
    "5. 浏览器访问: http://localhost:3001",
    "",
    "说明: 后端依赖 better-sqlite3 原生模块，需要在目标机器上执行 npm ci 编译。"
  ].join("\n"),
  "utf8"
);

console.log(`已生成单机部署包: ${releaseDir}`);
