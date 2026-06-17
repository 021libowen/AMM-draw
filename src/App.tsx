import { useCallback, useEffect, useMemo, useState, type ChangeEvent } from "react";
import { getAirportMap, listAirports, listPackages } from "./lib/api";
import {
  normalizeGeometryForExport,
  type AirportSummary,
  type Feature,
  type FeatureCollection,
  type ImportedPackage
} from "./lib/geojson";
import { MapEditor } from "./components/MapEditor";

const emptyCollection: FeatureCollection = {
  type: "FeatureCollection",
  features: []
};

export function App() {
  const [packages, setPackages] = useState<ImportedPackage[]>([]);
  const [airports, setAirports] = useState<AirportSummary[]>([]);
  const [selectedCycle, setSelectedCycle] = useState("");
  const [selectedAirport, setSelectedAirport] = useState("");
  const [airportInput, setAirportInput] = useState("");
  const [mapData, setMapData] = useState<FeatureCollection>(emptyCollection);
  const [drawnFeatures, setDrawnFeatures] = useState<Feature[]>([]);
  const [selectedFeatures, setSelectedFeatures] = useState<Feature[]>([]);
  const [hiddenLayers, setHiddenLayers] = useState<Set<string>>(() => new Set());
  const [overlayText, setOverlayText] = useState("");
  const [overlayData, setOverlayData] = useState<FeatureCollection | null>(null);
  const [overlayName, setOverlayName] = useState("");
  const [status, setStatus] = useState("准备就绪");
  const [sidebarOpen, setSidebarOpen] = useState(true);

  const selectedAirportInfo = useMemo(
    () => airports.find((airport) => airport.code === selectedAirport),
    [airports, selectedAirport]
  );

  const refreshPackages = useCallback(async () => {
    const result = await listPackages();
    setPackages(result.cycles);
    if (!selectedCycle && result.cycles[0]) {
      setSelectedCycle(result.cycles[0].cycle);
    }
  }, [selectedCycle]);

  useEffect(() => {
    refreshPackages().catch((error: unknown) => {
      setStatus(error instanceof Error ? error.message : "加载期数失败");
    });
  }, [refreshPackages]);

  useEffect(() => {
    if (!selectedCycle) {
      setAirports([]);
      setSelectedAirport("");
      return;
    }

    listAirports(selectedCycle)
      .then((result) => {
        setAirports(result.airports);
        setSelectedAirport(result.airports[0]?.code ?? "");
        setStatus("准备就绪");
      })
      .catch((error: unknown) => {
        setAirports([]);
        setStatus(error instanceof Error ? error.message : "加载机场列表失败");
      });
  }, [selectedCycle]);

  useEffect(() => {
    if (!selectedCycle || !selectedAirport) {
      setMapData(selectedAirportInfo?.outline ? outlineToCollection(selectedAirportInfo.outline) : emptyCollection);
      setSelectedFeatures([]);
      return;
    }

    getAirportMap(selectedCycle, selectedAirport)
      .then((data) => {
        const features = data.features.length
          ? data.features
          : selectedAirportInfo?.outline
            ? [selectedAirportInfo.outline]
            : [];
        setMapData({ type: "FeatureCollection", features });
        setDrawnFeatures([]);
        setSelectedFeatures([]);
      })
      .catch((error: unknown) => {
        setMapData(selectedAirportInfo?.outline ? outlineToCollection(selectedAirportInfo.outline) : emptyCollection);
        setStatus(error instanceof Error ? error.message : "加载机场地图失败");
      });
  }, [selectedAirport, selectedAirportInfo, selectedCycle]);

  useEffect(() => {
    if (!selectedAirport) {
      setAirportInput("");
      return;
    }
    const found = airports.find((airport) => airport.code === selectedAirport);
    setAirportInput(found ? formatAirportLabel(found) : selectedAirport);
  }, [airports, selectedAirport]);

  const handleAirportInputChange = (raw: string) => {
    setAirportInput(raw);
    const trimmed = raw.trim();
    if (!trimmed) {
      setSelectedAirport("");
      return;
    }
    const code = trimmed.split(" - ")[0].trim().toUpperCase();
    const matched =
      airports.find((airport) => airport.code === code) ??
      airports.find((airport) => formatAirportLabel(airport).toLowerCase() === trimmed.toLowerCase());
    if (matched) {
      setSelectedAirport(matched.code);
    }
  };

  const buildExportJson = () => {
    const stripped: Feature[] = [...selectedFeatures, ...drawnFeatures].map((feature) => ({
      type: "Feature",
      geometry: normalizeGeometryForExport(feature),
      properties: { notamtype: "AIRPORT" }
    }));
    return JSON.stringify({ type: "FeatureCollection", features: stripped } as FeatureCollection, null, 2);
  };

  const handleExport = () => {
    const json = buildExportJson();
    const blob = new Blob([json], { type: "application/geo+json" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `${selectedAirport || "amm"}-${selectedCycle || "draft"}.geojson`;
    anchor.click();
    URL.revokeObjectURL(url);
  };

  const handleCopyGeoJson = async () => {
    try {
      await navigator.clipboard.writeText(buildExportJson());
      setStatus("已复制到剪贴板");
    } catch {
      setStatus("复制失败，请手动导出");
    }
  };

  const applyOverlayGeoJson = (raw: string, name: string) => {
    try {
      const parsed = parseOverlayGeoJson(raw);
      setOverlayText(raw);
      setOverlayData(parsed);
      setOverlayName(name);
      setStatus(`已叠加 GeoJSON（${parsed.features.length} 项）`);
    } catch {
      setStatus("叠加 GeoJSON 格式错误");
    }
  };

  const handleOverlayFileChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.currentTarget.files?.[0];
    if (!file) {
      return;
    }
    try {
      applyOverlayGeoJson(await file.text(), file.name);
    } catch {
      setStatus("读取叠加文件失败");
    } finally {
      event.currentTarget.value = "";
    }
  };

  const handleApplyOverlayText = () => {
    applyOverlayGeoJson(overlayText, "粘贴内容");
  };

  const handleClearOverlay = () => {
    setOverlayText("");
    setOverlayData(null);
    setOverlayName("");
    setStatus("已清除叠加 GeoJSON");
  };

  return (
    <main className={`app-shell${sidebarOpen ? "" : " sidebar-collapsed"}`}>
      <aside className="sidebar" aria-hidden={!sidebarOpen}>
        <div className="sidebar-header">
          <h1>AMM 机场移动地图</h1>
          <button
            type="button"
            className="sidebar-toggle"
            onClick={() => setSidebarOpen(false)}
            title="收起侧栏"
            aria-label="收起侧栏"
          >
            ‹
          </button>
        </div>
        <p className="muted">选择期数和机场，绘制并导出 GeoJSON。</p>

        <section className="panel">
          <h2>数据包</h2>
          <label>
            期数
            <select
              value={selectedCycle}
              onChange={(event) => setSelectedCycle(event.target.value)}
            >
              <option value="">请选择</option>
              {packages.map((item) => (
                <option key={item.cycle} value={item.cycle}>
                  {item.valValid === 1 ? "✓ " : ""}{item.cycle}{item.valValid === 1 ? " （生效）" : ""}
                </option>
              ))}
            </select>
          </label>
          <label>
            机场
            <input
              type="text"
              list="amm-airport-options"
              value={airportInput}
              onChange={(event) => handleAirportInputChange(event.target.value)}
              placeholder="输入四码或名称，如 EBBR"
              disabled={!airports.length}
              autoComplete="off"
              spellCheck={false}
            />
            <datalist id="amm-airport-options">
              {airports.map((airport) => (
                <option key={airport.code} value={formatAirportLabel(airport)} />
              ))}
            </datalist>
          </label>
        </section>

        <section className="panel">
          <h2>操作</h2>
          <div className="panel-action-row">
            <button onClick={handleExport} disabled={!selectedFeatures.length && !drawnFeatures.length}>
              ⬇ 导出图形 ({selectedFeatures.length + drawnFeatures.length})
            </button>
            <button onClick={handleCopyGeoJson} disabled={!selectedFeatures.length && !drawnFeatures.length}>
              ⧉ 复制图形
            </button>
          </div>
          <p className="status">{status}</p>
        </section>

        <section className="panel">
          <div className="panel-heading">
            <h2>选中要素</h2>
            <span className="muted-tag">{selectedFeatures.length} 项</span>
          </div>
          {selectedFeatures.length === 0 ? (
            <p className="muted">点击地图要素逐个高亮，可多选；再次点击同一个要素可取消选中。</p>
          ) : (
            <button onClick={() => setSelectedFeatures([])}>清除选择</button>
          )}
        </section>

        <section className="panel">
          <h2>叠加 GeoJSON</h2>
          <label>
            导入文件
            <input
              type="file"
              accept=".json,.geojson,application/json,application/geo+json"
              onChange={handleOverlayFileChange}
            />
          </label>
          <label>
            粘贴 GeoJSON
            <textarea
              className="geojson-overlay-textarea"
              value={overlayText}
              onChange={(event) => setOverlayText(event.target.value)}
              placeholder='粘贴 FeatureCollection 或单个 Feature，例如 {"type":"FeatureCollection",...}'
              spellCheck={false}
            />
          </label>
          <div className="panel-action-row">
            <button onClick={handleApplyOverlayText} disabled={!overlayText.trim()}>
              ◎ 叠加显示
            </button>
            <button onClick={handleClearOverlay} disabled={!overlayData && !overlayText.trim()}>
              × 清除叠加
            </button>
          </div>
          <p className="status">
            {overlayData ? `${overlayName || "叠加数据"}：${overlayData.features.length} 项` : "未叠加外部 GeoJSON"}
          </p>
        </section>
      </aside>

      {!sidebarOpen && (
        <button
          type="button"
          className="sidebar-expand"
          onClick={() => setSidebarOpen(true)}
          title="展开侧栏"
          aria-label="展开侧栏"
        >
          ›
        </button>
      )}

      <MapEditor
        key={`${selectedCycle}:${selectedAirport}`}
        mapData={mapData}
        drawnFeatures={drawnFeatures}
        selectedFeatures={selectedFeatures}
        hiddenLayers={hiddenLayers}
        overlayData={overlayData}
        onDrawnFeaturesChange={setDrawnFeatures}
        onSelectionChange={setSelectedFeatures}
        onHiddenLayersChange={setHiddenLayers}
      />
    </main>
  );
}

function parseOverlayGeoJson(raw: string): FeatureCollection {
  const parsed = JSON.parse(raw) as unknown;
  if (!isRecord(parsed)) {
    throw new Error("Invalid GeoJSON");
  }

  if (parsed.type === "FeatureCollection" && Array.isArray(parsed.features)) {
    return {
      type: "FeatureCollection",
      features: parsed.features.map(normalizeOverlayFeature)
    };
  }

  if (parsed.type === "Feature") {
    return {
      type: "FeatureCollection",
      features: [normalizeOverlayFeature(parsed)]
    };
  }

  throw new Error("Invalid GeoJSON");
}

function normalizeOverlayFeature(value: unknown): Feature {
  if (!isRecord(value) || value.type !== "Feature" || !isRecord(value.geometry)) {
    throw new Error("Invalid Feature");
  }

  return {
    type: "Feature",
    geometry: value.geometry as Feature["geometry"],
    properties: isRecord(value.properties) ? value.properties : {}
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function formatAirportLabel(airport: AirportSummary): string {
  const name = airport.name?.trim();
  if (!name || name.toUpperCase() === airport.code.toUpperCase()) {
    return airport.code;
  }
  return `${airport.code} - ${name}`;
}

function outlineToCollection(feature: Feature): FeatureCollection {
  return {
    type: "FeatureCollection",
    features: [feature]
  };
}
