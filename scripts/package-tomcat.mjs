import { cpSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { execSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const webappDir = path.join(rootDir, "release", "tomcat-webapp", "amm");
const backendDir = path.join(rootDir, "release", "tomcat-webapp", "amm-api");

rmSync(path.join(rootDir, "release", "tomcat-webapp"), { recursive: true, force: true });
mkdirSync(path.join(webappDir, "WEB-INF"), { recursive: true });
mkdirSync(backendDir, { recursive: true });

execSync("npm run build:tomcat", { cwd: rootDir, stdio: "inherit" });

cpSync(path.join(rootDir, "dist"), webappDir, { recursive: true });

writeFileSync(
  path.join(webappDir, "WEB-INF", "web.xml"),
  `<?xml version="1.0" encoding="UTF-8"?>
<web-app xmlns="https://jakarta.ee/xml/ns/jakartaee"
         xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"
         xsi:schemaLocation="https://jakarta.ee/xml/ns/jakartaee
         https://jakarta.ee/xml/ns/jakartaee/web-app_6_0.xsd"
         version="6.0">
  <display-name>AMM Map Tool</display-name>
  <welcome-file-list>
    <welcome-file>index.html</welcome-file>
  </welcome-file-list>
</web-app>
`,
  "utf8"
);

for (const entry of ["server", "storage", "package.json", "package-lock.json", "tsconfig.json", ".env.example"]) {
  cpSync(path.join(rootDir, entry), path.join(backendDir, entry), { recursive: true });
}

writeFileSync(
  path.join(rootDir, "release", "tomcat-webapp", "README.txt"),
  [
    "AMM Tomcat 部署说明",
    "",
    "本项目前端可放 Tomcat，后端 API 必须单独用 Node.js 启动（SQLCipher 原生模块无法在 Tomcat 内运行）。",
    "",
    "一、部署前端到 Tomcat",
    "1. 将 amm/ 整个目录复制到 Tomcat 的 webapps/ 下",
    "2. 启动 Tomcat",
    "3. 访问: http://<host>:8080/amm/",
    "",
    "二、启动后端 API",
    "1. 进入 amm-api/ 目录",
    "2. 执行: npm ci --omit=dev",
    "3. 复制 .env.example 为 .env，配置 AMM_DATA_SOURCE / AMM_SQLCIPHER_KEY",
    "4. 执行: npm start",
    "5. 默认 API 地址: http://<host>:3001/api",
    "",
    "三、让前端连上 API（二选一）",
    "方案 A（推荐）: 重新打包前端并指定 API 地址",
    "  VITE_BASE_PATH=/amm/ VITE_API_BASE=http://<host>:3001 npm run build",
    "  然后把 dist/ 内容重新复制到 Tomcat webapps/amm/",
    "",
    "方案 B: 在 Tomcat 前加 Nginx/Apache 反向代理，把 /amm/api 转发到 http://127.0.0.1:3001/api",
    "  此时前端打包时 VITE_API_BASE 留空即可。",
    "",
    "四、更简单的替代方案（不用 Tomcat）",
    "在项目根目录执行:",
    "  npm run package:release",
    "  进入 release/amm-standalone，配置 .env 后 npm start",
    "  直接访问 http://<host>:3001"
  ].join("\n"),
  "utf8"
);

console.log(`已生成 Tomcat 部署包: ${path.join(rootDir, "release", "tomcat-webapp")}`);
