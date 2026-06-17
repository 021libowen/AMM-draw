# AMM 业务逻辑与流程说明

本文描述当前已实现功能的业务逻辑、数据流与前后端协作方式。架构与数据格式详见 [design.md](./design.md)。

---

## 1. 系统总览

```mermaid
flowchart TB
  subgraph Browser["浏览器"]
    App["App.tsx 侧栏状态"]
    Map["MapEditor.tsx 地图交互"]
  end

  subgraph Server["Express 后端 :3001"]
    PS["PackageService 数据包"]
    AIS["AirportIndexService 机场索引"]
    ADS["AirportDataService 机场地图"]
  end

  subgraph Storage["本地 storage/"]
    PKG["packages/*.zip"]
    EXT["extracted/期数/"]
    MAN["extracted/期数/manifest.json"]
  end

  subgraph DB["解压后数据"]
    CDB["Customers/*.db 普通 SQLite"]
    ADB["Airports/ICAO/*.db SQLCipher"]
  end

  App -->|REST| Server
  Map --> App
  PS --> PKG
  PS --> EXT
  PS --> MAN
  AIS --> CDB
  AIS --> ADB
  ADS --> ADB
  EXT --> CDB
  EXT --> ADB
```

| 模式 | 前端 | 后端 |
|------|------|------|
| 开发 | Vite `:5173`，`/api` 代理到 `:3001` | `tsx watch server/index.ts` |
| 生产 | 静态 `dist/` 由 Express 同端口提供 | `npm start` |

**配置**（项目根 `.env`）：

| 变量 | 作用 |
|------|------|
| `AMM_DATA_SOURCE` | 默认 ZIP 路径或 URL（导入时输入框留空则用此值） |
| `AMM_SQLCIPHER_KEY` | SQLCipher 解密密钥 |
| `AMM_STORAGE_DIR` | 存储根目录，默认 `storage` |
| `PORT` | 后端端口，默认 `3001` |

`.env` 由 `server/config.ts` 从项目根目录加载，不依赖启动时的工作目录。

---

## 2. 应用启动与状态初始化

### 2.1 页面加载链

1. `App` 挂载 → `GET /api/packages` 拉取已导入期数。
2. 若有期数且当前未选 → 自动选第一个 `cycle`。
3. `selectedCycle` 变化 → `GET /api/cycles/:cycle/airports` → 自动选第一个机场。
4. `selectedAirport` 变化 → `GET /api/cycles/:cycle/airports/:code/map` 拉地图 GeoJSON。
5. `MapEditor` 使用 `key={selectedCycle:selectedAirport}`：**换期数或机场时组件重建**，自定义绘制与底图选中全部清空。

### 2.2 前端核心状态（App.tsx）

| 状态 | 含义 |
|------|------|
| `packages` | 已导入期数列表 |
| `selectedCycle` | 当前期数 |
| `airports` / `selectedAirport` | 机场列表 / 当前 ICAO 四码 |
| `mapData` | 后端返回的 AMM 底图要素 |
| `drawnFeatures` | 用户自定义绘制（仅当前机场会话） |
| `selectedFeatures` | 从底图多选的要素 |
| `hiddenLayers` | 隐藏的 AMM 图层（按 `properties.layer` 小写匹配） |
| `sourcePath` | 导入 ZIP 的路径/URL 输入 |
| `isBusy` | 导入/上传进行中 |

---

## 3. 数据包导入

### 3.1 三种导入方式

| 方式 | 前端 | 后端 API | 说明 |
|------|------|----------|------|
| 路径/URL | 输入框 +「导入 ZIP」 | `POST /api/packages/import` `{ source }` | 留空则用 `AMM_DATA_SOURCE` |
| 本地上传 | 「上传本地文件」选 `.zip` | `POST /api/packages/upload` multipart | multer 临时目录，导入后删除临时文件 |
| 配置默认 | — | import 无 source 时用 `.env` | 适合服务端固定数据源 |

### 3.2 后端导入流程（PackageService.import）

```mermaid
sequenceDiagram
  participant UI as 前端
  participant API as POST import/upload
  participant PS as PackageService
  participant FS as 文件系统

  UI->>API: source 路径 / 上传文件
  API->>PS: import(source)
  PS->>PS: inferCycle(文件名)<br/>正则提取 4 位期数
  PS->>FS: 复制/下载到 packages/2605.zip
  PS->>FS: 删除并重建 extracted/2605/
  PS->>FS: 安全解压 ZIP
  PS->>FS: 写入 manifest.json
  PS-->>UI: cycle, status imported
  UI->>UI: refreshPackages()<br/>setSelectedCycle(cycle)
```

**期数识别**：文件名匹配 `/(?:^|_)(\d{4})(?:_|\.|$)/`，例如 `Airports_2605_20260512153143.zip` → `2605`。

**存储结构**：

```text
storage/
  packages/2605.zip
  extracted/2605/
    manifest.json
    Customers/...
    Airports/...
```

**同周期再导入**：覆盖 `packages/<cycle>.zip`，删除并重建 `extracted/<cycle>/`。

---

## 4. 期数选择

### 4.1 列表来源

**不是**遍历 `packages/` 下的 zip，而是：

1. 读取 `storage/extracted/` 下所有**子目录**（目录名 = 期数）。
2. 每个目录读取 `manifest.json`。
3. 解析成功的才进入列表。

对应代码：`PackageService.list()` → `readManifest(cycle)`。

### 4.2 路径归一化

读 manifest 时忽略其中的旧绝对路径，按当前机器重新计算：

- `packagePath` → `storage/packages/<cycle>.zip`
- `extractedPath` → `storage/extracted/<cycle>`

避免 Mac 打包路径在 Windows 上失效。

### 4.3 前端交互

- 下拉框绑定 `selectedCycle`。
- 切换期数 → 重拉机场列表 → 自动选首项 → 触发地图加载。
- 导入成功后自动选中新期数。

---

## 5. 机场选择

### 5.1 后端（AirportIndexService）

```mermaid
flowchart TD
  A["GET /api/cycles/:cycle/airports"] --> B["packageService.get(cycle)"]
  B --> C["extractedPath"]
  C --> D["loadOrBuildNameIndex"]
  D --> E{存在 Customers/*.db?}
  E -->|是| F["查 Airports 表<br/>普通 SQLite"]
  E -->|否| G["扫 Airports/ 子目录名"]
  F --> H["合并名称索引"]
  G --> H
  H --> I["AirportSummary[]"]
```

**名称索引**（缓存 `extracted/<cycle>/.aerodrome-names.json`）：

- 遍历 `Airports/<ICAO>/` 下加密 DB。
- 查询 `AerodromeReferencePoint_point` 的 `name`、`iata`。
- 显示名：`Name (IATA)`，无名称则仅四码。

**返回字段**：

| 字段 | 来源 |
|------|------|
| `code` | ICAO 四码 |
| `name` | 名称索引 + Customers 表 |
| `outline` | Customers 表 `GEOJSON` 字段（可选机场轮廓） |

### 5.2 前端

- 文本框 + `datalist` 联想（如 `ZBAA - Beijing...`）。
- 解析输入：取 ` - ` 前的四码，或全名匹配。
- 匹配成功 → 更新 `selectedAirport` → 请求地图。

---

## 6. 机场地图加载与渲染

### 6.1 后端（AirportDataService）

1. 定位机场 DB：`Airports/<CODE>/*.db`，或 `Airports/` 下文件名含四码的 `.db`。
2. SQLCipher 打开（`AMM_SQLCIPHER_KEY`，`cipher=sqlcipher`，`legacy=3`）。
3. 查 `geometry_columns` 获取所有空间表。
4. 读几何列 → 解析 SpatiaLite / GeoJSON / WKT → `Feature[]`。
5. 写入 `properties.layer`、`properties.sourceTable`（均为表名）。

### 6.2 前端底图渲染（MapEditor）

1. 按 `hiddenLayers` 过滤（`properties.layer` 小写）。
2. 按 `getLayerPriority` 排序后 `L.geoJSON` 渲染到 `baseGroup`。
3. 各表映射颜色/线宽/pane（`getAmmStyleSpec`，多 pane z-index）。
4. 生成文字标注（跑道号、滑行道、机位等）到 `labelGroup`。
5. **换机场** → `fitBounds` 自适应；清空底图选中。

**底图线宽随缩放**（`zoomend`）：

| zoom | 系数 |
|------|------|
| ≤14 | 1× |
| 15 | 1.25× |
| 16 | 1.6× |
| 17 | 2.1× |
| ≥18 | 2.6× |

选中或悬停中的图层跳过重算。

---

## 7. 图层可见性

**控件**：地图左上角「图层」（默认收起）。

**逻辑**：

- 8 个大类（机场范围、跑道、滑行道、机位、热点等），每类对应若干 `layer` 表名（见 `AMM_LAYER_CATEGORIES`）。
- `hiddenLayers: Set<string>` 存**被隐藏**的 layer 名（小写）。
- 勾选大类 = 显示该类全部 layer；取消 = 全部加入隐藏集。
- 「全部」：全开 / 全关（支持半选 indeterminate）。
- 变化后过滤 `mapData.features` 重绘，**不重新请求 API**。
- `hiddenLayers` 在 App 级，换机场不重置。

---

## 8. AMM 底图要素选择

| 操作 | 行为 |
|------|------|
| 单击要素 | 切换选中（多选） |
| 再次单击 | 取消选中 |
| 悬停 | 橙色高亮 |
| 选中 | 粉色高亮 + 加粗 |

- Leaflet layer 与 Feature 映射存于 `selectedLayersRef`。
- 状态回传 App 的 `selectedFeatures`；侧栏可「清除选择」。
- 换机场清空选中；隐藏图层导致要素消失时从选中列表剔除。

底图选中与自定义绘制相互独立。

---

## 9. 自定义绘制

### 9.1 工具（Leaflet.draw）

支持：点、线、面、矩形、圆（地理半径）。不支持 CircleMarker。

样式：绿色描边/浅绿填充；线宽随 zoom 略增（系数比底图温和）。

### 9.2 绘制完成流程

```mermaid
sequenceDiagram
  participant User as 用户
  participant LD as Leaflet.draw
  participant ME as MapEditor
  participant App as App

  User->>LD: 完成绘制
  LD->>ME: CREATED
  ME->>ME: prepareDrawnLayer
  ME->>ME: 加入 drawnItems
  ME->>ME: applyDrawnLineWeightForZoom
  ME->>App: onDrawnFeaturesChange
  Note over ME: 写入 undo 历史
```

属性：`properties.source = "user-drawn"`；圆额外有 `shape: "circle"`、`radius`（米）。

### 9.3 撤销 / 重做

- `historyPast` / `historyFuture` 存 `drawnFeatures` 快照。
- 工具栏撤销/重做；`skipHistoryRef` 可跳过程序化同步入栈。

### 9.4 批量编辑 / 删除（Leaflet.draw Edit 工具栏）

| 模式 | 行为 |
|------|------|
| 编辑 | 顶部横幅；拖顶点改形；保存/取消 |
| 删除 | 横幅；点图形删除或「全部删除」 |

此模式下隐藏自定义图形悬浮菜单。

---

## 10. 单个自定义图形操作

悬浮菜单：**编辑 | 删除 | 旋转**。

### 10.1 删除

从 `drawnItems` 移除 → 更新 `drawnFeatures`。

### 10.2 编辑（单元素）

启用 Leaflet 顶点编辑；点击地图外保存退出（click-away）。

### 10.3 旋转

1. 备份几何。
2. 图形蓝色虚线样式。
3. **鼠标悬停在图形上**才显示旋转光标；移出恢复默认。
4. 在图形上拖动 → 绕中心旋转；拖动中光标变蓝。
5. 点击地图外保存；取消则恢复备份。

### 10.4 拖拽 / 边框缩放（直接操作，非菜单）

**多边形/折线/矩形**：

| 区域 | 光标 | 操作 |
|------|------|------|
| 内部 | grab | 整体平移 |
| 边框 10px 内 | nwse-resize | 以中心等比缩放（最小 0.15×） |

**圆**：内部移动；边框改半径。

`drawToolActiveRef` 为 true 时（批量编辑/删除/旋转会话）禁用上述拖拽。

---

## 11. GeoJSON 导出

**触发**：侧栏「导出 GeoJSON」。  
**条件**：底图选中 + 自定义绘制总数 > 0。

**规则**：

- 合并 `selectedFeatures` 与 `drawnFeatures`。
- 仅保留 `geometry`；`properties` 置 `null`。
- 圆：`Point + radius` → 64 边 `Polygon`（`normalizeGeometryForExport`）。

**文件名**：`<四码>-<期数>.geojson`。

---

## 12. API 一览

| 方法 | 路径 | 作用 |
|------|------|------|
| GET | `/api/health` | 健康检查 |
| GET | `/api/packages` | 已导入期数 |
| POST | `/api/packages/import` | 路径/URL 导入 |
| POST | `/api/packages/upload` | 上传 ZIP 导入 |
| GET | `/api/cycles/:cycle/airports` | 机场列表 |
| GET | `/api/cycles/:cycle/airports/:code/map` | 机场 GeoJSON |

错误响应：`{ "error": "..." }`。

---

## 13. 典型用户流程

```mermaid
flowchart LR
  A["启动"] --> B["导入 ZIP"]
  B --> C["选期数"]
  C --> D["选机场"]
  D --> E["查看底图"]
  E --> F["开关图层"]
  E --> G["选中底图要素"]
  E --> H["自定义绘制"]
  H --> I["编辑/旋转/缩放"]
  G --> J["导出 GeoJSON"]
  I --> J
```

---

## 14. 关键规则速查

| 问题 | 答案 |
|------|------|
| 期数列表从哪来？ | `storage/extracted/<期数>/manifest.json` 存在的目录 |
| 为何不扫 packages？ | packages 仅 zip 备份；列表以解压+manifest 为准 |
| 换机场会丢什么？ | 自定义绘制、底图选中；图层隐藏偏好保留 |
| 无详细地图时？ | 可回退 Customers 表 `outline` 轮廓 |
| 读加密库失败？ | 检查 `AMM_SQLCIPHER_KEY` |
| 源码拷到 Windows 路径不对？ | 改 `.env`；清理或重建 `storage/extracted`；manifest 已做路径归一化 |

---

## 相关文档

- [design.md](./design.md) — 架构、数据格式、模块设计
- [../scripts/PACKAGE.md](../scripts/PACKAGE.md) — 离线打包与部署
