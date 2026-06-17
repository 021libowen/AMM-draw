# AMM 机场移动地图工具

这是一个用于加载、浏览、编辑并导出机场移动地图 GeoJSON 的网页工具。

## 快速开始

```bash
npm install
cp .env.example .env
npm run dev
```

启动后：

- 前端：`http://localhost:5173`
- 后端：`http://localhost:3001`

## 当前能力

- 支持导入本地或 URL AMM ZIP 数据包。
- 支持按期数列出已导入数据包。
- 提供机场列表与机场地图 API 的服务层骨架。
- 前端支持地图展示、要素点击、点线面绘制、删除绘制内容和导出 GeoJSON。

## 后续接入

机场 DB 采用 SQLCipher 3.4.0 加密，读取前需要在 `.env` 中配置：

```bash
AMM_SQLCIPHER_KEY=你的解密密钥
```

设计细节见 `docs/design.md`。
