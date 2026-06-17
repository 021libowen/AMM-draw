# 机场移动地图（AMM）网页工具设计文档

> 各功能的详细业务流程、状态机与 API 协作见 [business-flow.md](./business-flow.md)。

## 1. 背景与目标

本项目用于在网页上加载机场移动地图（AMM）数据，展示机场轮廓、滑行道、跑道、停机位等地图元素，并支持用户在地图上点击要素、绘制点/线/面图形，最终导出 GeoJSON。

核心目标：

- 支持从指定路径自动拉取 AMM ZIP 数据包。
- 支持自动解压 ZIP，并读取 `Customers` 与 `Airports` 两类数据。
- 支持选择期数与机场。
- 支持地图元素点击、高亮、属性查看。
- 支持点、线、面绘制和编辑，操作保持流畅。
- 支持将当前地图要素与用户绘制内容导出为 GeoJSON。

## 2. 数据说明

AMM ZIP 解压后的目录结构预计如下：

```text
Airports/
  <airport>/
    <hash>.db
  ...
Customers.xml
Customers/
  <customer>.db
```

实际样例包中，`Customers.xml` 指向 `Customers/<cycle>.db`。该 DB 为普通 SQLite，包含可用表 `Airports`，用于维护机场索引、机场 DB 路径，以及对应机场的 GeoJSON 轮廓。

`Airports` 中每个机场对应一个加密 DB，数据库采用 SQLCipher 3.4.0 加密。当前验证可用参数为 `cipher='sqlcipher'`、`legacy=3`、`key='NavChina'`。密钥通过本地 `.env` 注入，不提交到代码仓库。

## 3. 总体架构

项目采用前后端分离但同仓库开发：

- 前端：React + TypeScript + Vite，负责地图展示、交互、绘制、编辑和导出。
- 后端：Node.js + Express + TypeScript，负责 ZIP 拉取、解压、SQLCipher DB 读取、机场/期数索引和 GeoJSON API。
- 本地存储：`storage/packages` 保存原始 ZIP，`storage/extracted` 保存解压结果。

```text
Browser
  |
  | REST API
  v
Express Server
  |-- PackageService: 拉取、校验、解压 ZIP
  |-- AirportIndexService: 读取 Customers DB 中的 Airports 表
  |-- AirportDataService: 读取 Airports/<airport>.db
  |-- GeoJsonService: 组装地图要素和导出数据
```

## 4. 模块设计

### 4.1 数据包管理

职责：

- 从本地路径或 HTTP(S) URL 获取 AMM ZIP。
- 根据文件名或配置识别期数，例如 `2605`。
- 将 ZIP 存入 `storage/packages/<cycle>.zip`。
- 解压到 `storage/extracted/<cycle>/`。
- 建立期数清单，供前端选择。

接口：

- `GET /api/packages`：返回已导入期数。
- `POST /api/packages/import`：根据路径或 URL 导入 ZIP。

### 4.2 机场索引

职责：

- 打开 `Customers` 下的 DB。
- 查询 `Airports` 表，读取机场索引、机场代码、机场名称、机场轮廓 GeoJSON。
- 返回前端机场选择列表。

接口：

- `GET /api/cycles/:cycle/airports`：返回某期数下机场列表。

### 4.3 机场地图数据

职责：

- 根据期数和机场代码定位 `Airports/<airport>.db`。
- 使用 SQLCipher 3.4.0 兼容参数打开加密 DB。
- 将跑道、滑行道、停机位等数据转换为 GeoJSON FeatureCollection。
- 将不同图层标注 `layer`、`sourceTable`、`airportCode` 等属性，便于前端点击和样式渲染。

接口：

- `GET /api/cycles/:cycle/airports/:airportCode/map`：返回机场地图 GeoJSON。

### 4.4 地图编辑器

职责：

- 渲染机场底图与 AMM 图层。
- 支持点击 Feature，并在侧边栏显示属性。
- 支持绘制点、线、面。
- 支持编辑、删除用户绘制图形。
- 导出时合并用户绘制内容，生成标准 GeoJSON。

前端状态：

- `selectedCycle`：当前期数。
- `selectedAirport`：当前机场。
- `mapFeatures`：后端返回的机场地图要素。
- `drawnFeatures`：用户绘制要素。
- `selectedFeature`：当前点击选中的要素。

## 5. API 草案

### 5.1 获取期数

```http
GET /api/packages
```

响应：

```json
{
  "cycles": [
    {
      "cycle": "2605",
      "packagePath": "storage/packages/2605.zip",
      "importedAt": "2026-05-18T00:00:00.000Z"
    }
  ]
}
```

### 5.2 导入 ZIP

```http
POST /api/packages/import
Content-Type: application/json

{
  "source": "/path/to/Airports_2605_20260512153143.zip"
}
```

响应：

```json
{
  "cycle": "2605",
  "status": "imported"
}
```

### 5.3 获取机场列表

```http
GET /api/cycles/2605/airports
```

响应：

```json
{
  "airports": [
    {
      "code": "ZBAA",
      "name": "Beijing Capital",
      "outline": {
        "type": "Feature",
        "geometry": {
          "type": "Polygon",
          "coordinates": []
        },
        "properties": {}
      }
    }
  ]
}
```

### 5.4 获取机场地图

```http
GET /api/cycles/2605/airports/ZBAA/map
```

响应：

```json
{
  "type": "FeatureCollection",
  "features": []
}
```

## 6. 性能设计

- 前端使用 Canvas/WebGL 地图库渲染大量 Feature，避免 DOM 标记过多导致卡顿。
- 地图数据按机场加载，不一次性加载全量期数数据。
- 后端对机场 GeoJSON 转换结果做文件缓存，例如 `storage/cache/<cycle>/<airport>.geojson`。
- 前端点击交互使用空间索引或地图库内置 hit-test。
- 绘制层与底图层分离，用户编辑不会触发底图重算。

## 7. 安全与配置

敏感配置通过环境变量提供：

- `AMM_DATA_SOURCE`：默认 ZIP 来源路径或 URL。
- `AMM_SQLCIPHER_KEY`：SQLCipher 解密密钥。
- `AMM_STORAGE_DIR`：数据存储目录，默认 `storage`。

注意：

- 解密密钥不提交到仓库。
- ZIP 解压需要防止路径穿越。
- API 需要限制可导入路径，生产环境建议只允许配置好的白名单目录或对象存储地址。

## 8. 里程碑

第一阶段：

- 完成项目骨架。
- 支持导入 ZIP 和列出期数。
- 前端完成期数/机场选择 UI。
- 前端支持加载示例 GeoJSON、点击要素、绘制图形、导出 GeoJSON。

第二阶段：

- 接入 SQLCipher 3.4.0 加密 DB。
- 实现 `Customers.Airports` 表解析。
- 梳理机场 DB 表结构并转换为标准 GeoJSON。

第三阶段：

- 增加缓存、错误提示、加载状态。
- 优化大机场地图渲染和点击性能。
- 增加导入记录、数据版本管理与测试。
