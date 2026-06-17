import { useEffect, useMemo, useRef, useState } from "react";
import L from "leaflet";
import "leaflet-draw";
import type { Feature, FeatureCollection } from "../lib/geojson";
import { readCircleRadiusMeters } from "../lib/geojson";

function cloneDrawnFeatures(features: Feature[]): Feature[] {
  return JSON.parse(JSON.stringify(features)) as Feature[];
}

function patchLeafletDrawImmediateActions() {
  const proto = L.EditToolbar.prototype as L.EditToolbar & {
    __ammPatched?: boolean;
    enabled?: () => boolean;
    disable?: () => void;
    getActions?: () => unknown[];
  };
  if (proto.__ammPatched) {
    return;
  }
  proto.__ammPatched = true;

  proto.getActions = function () {
    return [];
  };

  proto.disable = function () {
    const toolbar = this as L.EditToolbar & {
      enabled?: () => boolean;
    };
    if (!toolbar.enabled?.()) {
      return;
    }
    (L.Toolbar.prototype as { disable?: () => void }).disable?.call(this);
  };
}

patchLeafletDrawImmediateActions();

type DrawToolMode = "edit" | "delete" | null;
type SingleElementSession = "edit" | "rotate";

interface LayerGeometryBackup {
  latlng?: L.LatLng;
  latlngs?: unknown;
  radius?: number;
}

interface RotateSession {
  layer: L.Layer;
  center: L.LatLng;
  original: LayerGeometryBackup;
  startAngle: number | null;
  isDragging: boolean;
}

interface DrawnLayerUiHandlers {
  showMenu: (layer: L.Layer, position: DrawnLayerMenuPosition) => void;
  scheduleHideMenu: () => void;
  cancelHideMenu: () => void;
  canShowMenu: () => boolean;
}

interface DrawnLayerMenuPosition {
  x: number;
  y: number;
  placement: "top" | "bottom" | "right";
}

function getDrawEditToolbar(drawControl: L.Control.Draw | null) {
  if (!drawControl) {
    return undefined;
  }
  return (
    drawControl as L.Control.Draw & {
      _toolbars?: {
        edit?: L.EditToolbar & {
          enabled?: () => boolean;
          _activeMode?: {
            handler?: {
              save?: () => void;
              revertLayers?: () => void;
            };
          };
        };
      };
    }
  )._toolbars?.edit;
}

function disableDrawEditToolbar(drawControl: L.Control.Draw | null) {
  const toolbar = getDrawEditToolbar(drawControl);
  if (!toolbar?.enabled?.()) {
    return;
  }
  (L.Toolbar.prototype as { disable?: () => void }).disable?.call(toolbar);
}

interface MapEditorProps {
  mapData: FeatureCollection;
  drawnFeatures: Feature[];
  selectedFeatures: Feature[];
  hiddenLayers: Set<string>;
  overlayData: FeatureCollection | null;
  onDrawnFeaturesChange: (features: Feature[]) => void;
  onSelectionChange: (features: Feature[]) => void;
  onHiddenLayersChange: (next: Set<string>) => void;
}

interface AmmLayerCategory {
  key: string;
  label: string;
  layers: string[];
}

const AMM_LAYER_CATEGORIES: AmmLayerCategory[] = [
  {
    key: "airport",
    label: "机场范围",
    layers: ["airportarea_region", "airportmovementarea_region"]
  },
  {
    key: "overlay",
    label: "信息覆盖（频率/路线）",
    layers: [
      "frequencyarea_region",
      "frequencyarea_polyline",
      "frequencyareatext_polyline",
      "route_polyline",
      "standardtaxiroute_polyline"
    ]
  },
  {
    key: "runway",
    label: "跑道",
    layers: [
      "runwayelement_region",
      "runwaystrip_region",
      "runwaydisplacedarea_region",
      "runwaymarking_region",
      "runwaypaintedcenterline_polyline",
      "paintedcenterline_polyline",
      "painteddelayline_polyline",
      "runwaythreshold_point",
      "runwaynode_point",
      "runwaycenterlinepoint_point",
      "touchdownandliftoffarea_region",
      "touchdownliftoffarea_region"
    ]
  },
  {
    key: "runwayaux",
    label: "跑道末端辅助区",
    layers: ["clearway_region", "stopway_region", "runwayendsafetyarea_region"]
  },
  {
    key: "taxiway",
    label: "滑行道",
    layers: [
      "taxiwayelement_region",
      "taxiwaycenterline_polyline",
      "taxiwaycenterline2_polyline",
      "taxiwayguidanceline_polyline",
      "taxiwayholdingposition_polyline",
      "taxiwayintersectionmarking_polyline",
      "taxiwaycenterlinetext_polyline",
      "taxiwaycenterlinetext2_polyline",
      "lowvisibilitytaxiline_polyline"
    ]
  },
  {
    key: "apron",
    label: "停机坪与机位",
    layers: ["apronelement_region", "parkingstandlocation_point", "standguidanceline_polyline"]
  },
  {
    key: "hazard",
    label: "热点与禁限区 / 施工",
    layers: [
      "hotspot_region",
      "restrictedarea_region",
      "prohibitionmark_region",
      "constructionarea_region"
    ]
  },
  {
    key: "nav",
    label: "导航与建筑",
    layers: [
      "instrumentlandingsystem_region",
      "aerodromereferencepoint_point",
      "verticalpointstructure_point",
      "verticalpolygonalstructure_region"
    ]
  },
  {
    key: "lighting",
    label: "灯光",
    layers: ["aerodromesurfacelighting_point", "aerodromesurfacelighting_polyline"]
  }
];

export function MapEditor({
  mapData,
  drawnFeatures,
  selectedFeatures,
  hiddenLayers,
  overlayData,
  onDrawnFeaturesChange,
  onSelectionChange,
  onHiddenLayersChange
}: MapEditorProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const baseGroupRef = useRef<L.FeatureGroup | null>(null);
  const baseLayerRef = useRef<L.GeoJSON | null>(null);
  const drawLayerRef = useRef<L.FeatureGroup | null>(null);
  const overlayLayerRef = useRef<L.GeoJSON | null>(null);
  const labelLayerRef = useRef<L.LayerGroup | null>(null);
  const selectedLayersRef = useRef<Map<L.Layer, Feature>>(new Map());
  const selectedFeaturesRef = useRef<Feature[]>(selectedFeatures);
  const drawnFeaturesRef = useRef(drawnFeatures);
  const onSelectionChangeRef = useRef(onSelectionChange);
  const toggleSelectionRef = useRef<(layer: L.Layer, feature: Feature) => void>(() => undefined);
  const lastFittedMapDataRef = useRef<FeatureCollection | null>(null);
  const drawToolActiveRef = useRef(false);
  const drawControlRef = useRef<L.Control.Draw | null>(null);
  const skipHistoryRef = useRef(false);
  const historyPastRef = useRef<Feature[][]>([]);
  const historyFutureRef = useRef<Feature[][]>([]);
  const onDrawnFeaturesChangeRef = useRef(onDrawnFeaturesChange);
  const [historyTick, setHistoryTick] = useState(0);
  const [drawToolMode, setDrawToolMode] = useState<DrawToolMode>(null);
  const drawToolModeRef = useRef<DrawToolMode>(null);
  const hoveredDrawnLayerRef = useRef<L.Layer | null>(null);
  const activeSingleLayerRef = useRef<L.Layer | null>(null);
  const singleLayerBackupRef = useRef<LayerGeometryBackup | null>(null);
  const rotateSessionRef = useRef<RotateSession | null>(null);
  const rotateHandlersRef = useRef<(() => void) | null>(null);
  const drawnMenuHideTimerRef = useRef<number | null>(null);
  const singleElementSessionRef = useRef<SingleElementSession | null>(null);
  const singleElementClickAwayRef = useRef<(() => void) | null>(null);
  const finishSingleLayerToolRef = useRef<(save: boolean) => void>(() => undefined);
  const drawnLayerUiRef = useRef<DrawnLayerUiHandlers>({
    showMenu: () => undefined,
    scheduleHideMenu: () => undefined,
    cancelHideMenu: () => undefined,
    canShowMenu: () => true
  });
  const [drawnLayerMenu, setDrawnLayerMenu] = useState<DrawnLayerMenuPosition | null>(null);

  useEffect(() => {
    drawToolModeRef.current = drawToolMode;
  }, [drawToolMode]);

  useEffect(() => {
    onSelectionChangeRef.current = onSelectionChange;
  }, [onSelectionChange]);

  useEffect(() => {
    onDrawnFeaturesChangeRef.current = onDrawnFeaturesChange;
  }, [onDrawnFeaturesChange]);

  useEffect(() => {
    selectedFeaturesRef.current = selectedFeatures;
  }, [selectedFeatures]);

  useEffect(() => {
    toggleSelectionRef.current = (layer: L.Layer, feature: Feature) => {
      const selectedLayers = selectedLayersRef.current;
      if (selectedLayers.has(layer)) {
        selectedLayers.delete(layer);
        resetLayerHighlight(layer);
        const map = mapRef.current;
        if (map) {
          applyLineWeightForLayer(layer, map.getZoom());
        }
        applyHoverStyle(layer);
      } else {
        selectedLayers.set(layer, feature);
        applyHighlightStyle(layer);
      }
      onSelectionChangeRef.current([...selectedLayers.values()]);
    };
  }, []);

  const applyDrawnFeatures = (next: Feature[]) => {
    const current = drawnFeaturesRef.current;
    const unchanged =
      current.length === next.length &&
      current.every((feature, index) => drawnFeaturesEquivalent(feature, next[index]));
    if (unchanged) {
      skipHistoryRef.current = false;
      return;
    }

    if (!skipHistoryRef.current) {
      historyPastRef.current.push(cloneDrawnFeatures(current));
      historyFutureRef.current = [];
      setHistoryTick((tick) => tick + 1);
    }
    skipHistoryRef.current = false;
    onDrawnFeaturesChangeRef.current(next);
  };

  useEffect(() => {
    drawnFeaturesRef.current = drawnFeatures;
  }, [drawnFeatures]);

  const hideDrawnLayerMenu = () => {
    if (drawnMenuHideTimerRef.current !== null) {
      window.clearTimeout(drawnMenuHideTimerRef.current);
      drawnMenuHideTimerRef.current = null;
    }
    hoveredDrawnLayerRef.current = null;
    setDrawnLayerMenu(null);
  };

  const scheduleHideDrawnLayerMenu = () => {
    if (drawnMenuHideTimerRef.current !== null) {
      window.clearTimeout(drawnMenuHideTimerRef.current);
    }
    drawnMenuHideTimerRef.current = window.setTimeout(() => {
      hideDrawnLayerMenu();
    }, 220);
  };

  const cleanupRotateSession = (revert: boolean) => {
    const map = mapRef.current;
    const session = rotateSessionRef.current;
    rotateHandlersRef.current?.();
    rotateHandlersRef.current = null;
    if (map && rotateSessionRef.current) {
      updateRotateCursor(map, session?.layer ?? null, "none");
    }
    if (revert && session) {
      restoreLayerGeometry(session.layer, session.original);
    }
    rotateSessionRef.current = null;
  };

  const cleanupAllTransformSessions = (revert: boolean) => {
    cleanupRotateSession(revert);
  };

  const finishSingleLayerTool = (save: boolean) => {
    singleElementClickAwayRef.current?.();
    singleElementClickAwayRef.current = null;

    const drawnItems = drawLayerRef.current;
    const layer = activeSingleLayerRef.current;
    const mode = singleElementSessionRef.current;

    hideDrawnLayerMenu();

    if (mode === "rotate") {
      cleanupRotateSession(!save);
      if (layer) {
        restoreDrawnLayerAppearance(layer);
      }
    } else if (layer) {
      if (!save && singleLayerBackupRef.current) {
        restoreLayerGeometry(layer, singleLayerBackupRef.current);
      }
      restoreDrawnLayerAppearance(layer);
    }

    activeSingleLayerRef.current = null;
    singleLayerBackupRef.current = null;
    singleElementSessionRef.current = null;
    drawToolActiveRef.current = false;

    if (!drawnItems) {
      return;
    }

    if (save) {
      applyDrawnFeatures(layerGroupToFeatures(drawnItems));
    } else if (mode === "rotate" || layer) {
      skipHistoryRef.current = true;
      onDrawnFeaturesChangeRef.current(layerGroupToFeatures(drawnItems));
    }
  };

  finishSingleLayerToolRef.current = finishSingleLayerTool;

  const handleDeleteDrawnLayer = (layer: L.Layer) => {
    const drawnItems = drawLayerRef.current;
    if (!drawnItems || !drawnItems.hasLayer(layer)) {
      return;
    }
    hideDrawnLayerMenu();
    drawnItems.removeLayer(layer);
    applyDrawnFeatures(layerGroupToFeatures(drawnItems));
  };

  const handleStartDrawnLayerEdit = (layer: L.Layer) => {
    const map = mapRef.current;
    if (!map || !enableSingleLayerEdit(layer)) {
      return;
    }
    hideDrawnLayerMenu();
    cleanupAllTransformSessions(true);
    activeSingleLayerRef.current = layer;
    singleLayerBackupRef.current = backupLayerGeometry(layer);
    singleElementSessionRef.current = "edit";
    drawToolActiveRef.current = true;
    singleElementClickAwayRef.current = attachSingleElementClickAway(map, layer, () => {
      finishSingleLayerToolRef.current(true);
    });
  };

  const handleStartDrawnLayerRotate = (layer: L.Layer) => {
    const map = mapRef.current;
    if (!map) {
      return;
    }
    const center = getLayerLatLngCenter(layer);
    if (!center) {
      return;
    }

    hideDrawnLayerMenu();
    cleanupAllTransformSessions(true);

    const original = backupLayerGeometry(layer);
    activeSingleLayerRef.current = layer;
    singleLayerBackupRef.current = original;
    singleElementSessionRef.current = "rotate";
    rotateSessionRef.current = {
      layer,
      center,
      original,
      startAngle: null,
      isDragging: false
    };
    drawToolActiveRef.current = true;
    applyDrawnLayerRotateStyle(layer);
    singleElementClickAwayRef.current = attachSingleElementClickAway(map, layer, () => {
      finishSingleLayerToolRef.current(true);
    });

    const onMouseDown = (event: L.LeafletMouseEvent) => {
      const session = rotateSessionRef.current;
      if (!session || !isInteractionOnDrawnLayer(event, session.layer)) {
        return;
      }
      const centerPoint = map.latLngToContainerPoint(session.center);
      session.startAngle = Math.atan2(
        event.containerPoint.y - centerPoint.y,
        event.containerPoint.x - centerPoint.x
      );
      session.isDragging = true;
      updateRotateCursor(map, session.layer, "dragging");
      map.dragging.disable();
      L.DomEvent.preventDefault(event.originalEvent);
      L.DomEvent.stopPropagation(event);
    };

    const onMouseMove = (event: L.LeafletMouseEvent) => {
      const session = rotateSessionRef.current;
      if (!session) {
        return;
      }

      if (session.isDragging && session.startAngle !== null) {
        const centerPoint = map.latLngToContainerPoint(session.center);
        const currentAngle = Math.atan2(
          event.containerPoint.y - centerPoint.y,
          event.containerPoint.x - centerPoint.x
        );
        applyLayerRotation(session.layer, session.center, currentAngle - session.startAngle, map, session.original);
        return;
      }

      updateRotateCursor(
        map,
        session.layer,
        isInteractionOnDrawnLayer(event, session.layer) ? "hover" : "none"
      );
    };

    const onMouseUp = (event: L.LeafletMouseEvent) => {
      const session = rotateSessionRef.current;
      if (!session) {
        return;
      }
      session.isDragging = false;
      session.startAngle = null;
      map.dragging.enable();
      updateRotateCursor(
        map,
        session.layer,
        isInteractionOnDrawnLayer(event, session.layer) ? "hover" : "none"
      );
    };

    map.on("mousedown", onMouseDown);
    map.on("mousemove", onMouseMove);
    map.on("mouseup", onMouseUp);

    rotateHandlersRef.current = () => {
      map.off("mousedown", onMouseDown);
      map.off("mousemove", onMouseMove);
      map.off("mouseup", onMouseUp);
      map.dragging.enable();
    };
  };

  drawnLayerUiRef.current = {
    showMenu: (layer, position) => {
      if (!drawnLayerUiRef.current.canShowMenu()) {
        return;
      }
      hoveredDrawnLayerRef.current = layer;
      setDrawnLayerMenu(position);
    },
    scheduleHideMenu: scheduleHideDrawnLayerMenu,
    cancelHideMenu: () => {
      if (drawnMenuHideTimerRef.current !== null) {
        window.clearTimeout(drawnMenuHideTimerRef.current);
        drawnMenuHideTimerRef.current = null;
      }
    },
    canShowMenu: () =>
      !drawToolActiveRef.current &&
      drawToolModeRef.current === null &&
      singleElementSessionRef.current === null
  };

  const handleUndoDrawn = () => {
    const past = historyPastRef.current;
    if (!past.length) {
      return;
    }
    historyFutureRef.current.push(cloneDrawnFeatures(drawnFeaturesRef.current));
    const previous = past.pop()!;
    skipHistoryRef.current = true;
    onDrawnFeaturesChangeRef.current(previous);
    setHistoryTick((tick) => tick + 1);
  };

  const handleRedoDrawn = () => {
    const future = historyFutureRef.current;
    if (!future.length) {
      return;
    }
    historyPastRef.current.push(cloneDrawnFeatures(drawnFeaturesRef.current));
    const next = future.pop()!;
    skipHistoryRef.current = true;
    onDrawnFeaturesChangeRef.current(next);
    setHistoryTick((tick) => tick + 1);
  };

  const handleSaveDrawMode = () => {
    const drawnItems = drawLayerRef.current;
    const toolbar = getDrawEditToolbar(drawControlRef.current);
    if (!drawnItems || !toolbar?.enabled?.()) {
      return;
    }
    toolbar._activeMode?.handler?.save?.();
    disableDrawEditToolbar(drawControlRef.current);
    applyDrawnFeatures(layerGroupToFeatures(drawnItems));
  };

  const handleCancelDrawMode = () => {
    const drawnItems = drawLayerRef.current;
    const toolbar = getDrawEditToolbar(drawControlRef.current);
    if (!drawnItems || !toolbar?.enabled?.()) {
      return;
    }
    toolbar._activeMode?.handler?.revertLayers?.();
    disableDrawEditToolbar(drawControlRef.current);
    skipHistoryRef.current = true;
    onDrawnFeaturesChangeRef.current(layerGroupToFeatures(drawnItems));
  };

  const handleDeleteAllDrawn = () => {
    const drawnItems = drawLayerRef.current;
    const toolbar = getDrawEditToolbar(drawControlRef.current);
    if (!drawnItems || !toolbar?.enabled?.()) {
      return;
    }
    const handler = toolbar._activeMode?.handler as {
      removeAllLayers?: () => void;
      save?: () => void;
    };
    if (handler?.removeAllLayers) {
      handler.removeAllLayers();
    } else {
      drawnItems.clearLayers();
      handler?.save?.();
    }
    disableDrawEditToolbar(drawControlRef.current);
    drawToolActiveRef.current = false;
    setDrawToolMode(null);
    applyDrawnFeatures([]);
  };

  const canUndoDrawn = useMemo(
    () => historyPastRef.current.length > 0,
    [historyTick, drawnFeatures.length]
  );
  const canRedoDrawn = useMemo(
    () => historyFutureRef.current.length > 0,
    [historyTick, drawnFeatures.length]
  );

  useEffect(() => {
    if (!containerRef.current || mapRef.current) {
      return;
    }

    const map = L.map(containerRef.current, {
      zoomControl: true
    }).setView([31.5, 121.8], 12);

    setupAmmPanes(map);

    const drawnItems = new L.FeatureGroup();
    drawnItems.addTo(map);

    const baseGroup = L.featureGroup().addTo(map);
    const labelGroup = L.layerGroup().addTo(map);

    const drawControl = new L.Control.Draw({
      draw: {
        marker: false,
        polyline: {
          shapeOptions: drawnPathStyle()
        },
        polygon: {
          showArea: false,
          shapeOptions: drawnPathStyle()
        },
        rectangle: {
          showArea: false,
          shapeOptions: drawnPathStyle()
        },
        circle: {
          shapeOptions: drawnPathStyle()
        },
        circlemarker: false
      },
      edit: {
        featureGroup: drawnItems,
        remove: true
      }
    });
    map.addControl(drawControl);
    drawControlRef.current = drawControl;

    const commitDrawnFromGroup = () => {
      applyDrawnFeatures(layerGroupToFeatures(drawnItems));
    };

    map.on(L.Draw.Event.CREATED, (event: L.LeafletEvent) => {
      const drawEvent = event as L.DrawEvents.Created;
      prepareDrawnLayer(drawEvent.layer, map, commitDrawnFromGroup, drawToolActiveRef, drawnLayerUiRef);
      drawnItems.addLayer(drawEvent.layer);
      applyDrawnLineWeightForZoom(map, drawnItems);
      commitDrawnFromGroup();
    });

    map.on(L.Draw.Event.EDITSTART, () => {
      if (singleElementSessionRef.current) {
        finishSingleLayerToolRef.current(true);
      }
      drawToolActiveRef.current = true;
      activeSingleLayerRef.current = null;
      singleLayerBackupRef.current = null;
      drawnItems.eachLayer((layer) => clearDrawnLayerEditState(layer));
      setDrawToolMode("edit");
    });

    map.on(L.Draw.Event.DELETESTART, () => {
      if (singleElementSessionRef.current) {
        finishSingleLayerToolRef.current(true);
      }
      drawToolActiveRef.current = true;
      activeSingleLayerRef.current = null;
      singleLayerBackupRef.current = null;
      drawnItems.eachLayer((layer) => clearDrawnLayerEditState(layer));
      setDrawToolMode("delete");
    });

    map.on(L.Draw.Event.EDITSTOP, () => {
      drawToolActiveRef.current = false;
      setDrawToolMode(null);
      drawnItems.eachLayer((layer) => restoreDrawnLayerAppearance(layer));
    });

    map.on(L.Draw.Event.DELETESTOP, () => {
      drawToolActiveRef.current = false;
      setDrawToolMode(null);
      drawnItems.eachLayer((layer) => restoreDrawnLayerAppearance(layer));
    });

    mapRef.current = map;
    drawLayerRef.current = drawnItems;
    baseGroupRef.current = baseGroup;
    labelLayerRef.current = labelGroup;

    const resizeObserver = new ResizeObserver(() => {
      window.requestAnimationFrame(() => map.invalidateSize());
    });
    if (containerRef.current) {
      resizeObserver.observe(containerRef.current);
    }

    return () => {
      singleElementClickAwayRef.current?.();
      rotateHandlersRef.current?.();
      hideDrawnLayerMenu();
      resizeObserver.disconnect();
      map.remove();
      mapRef.current = null;
      drawControlRef.current = null;
      drawLayerRef.current = null;
      overlayLayerRef.current = null;
      baseGroupRef.current = null;
      labelLayerRef.current = null;
      baseLayerRef.current = null;
      selectedLayersRef.current.clear();
    };
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    const baseGroup = baseGroupRef.current;
    const labelGroup = labelLayerRef.current;
    if (!map || !baseGroup || !labelGroup) {
      return;
    }

    const isAirportChanged = lastFittedMapDataRef.current !== mapData;
    const previousSelected = isAirportChanged
      ? new Set<Feature>()
      : new Set<Feature>(selectedFeaturesRef.current);

    baseGroup.clearLayers();
    labelGroup.clearLayers();
    selectedLayersRef.current.clear();

    const visibleFeatures = mapData.features.filter((feature) => {
      const layer = String(feature.properties.layer ?? "").toLowerCase();
      return !hiddenLayers.has(layer);
    });

    const sortedFeatures = [...visibleFeatures].sort((a, b) => {
      return getLayerPriority(a) - getLayerPriority(b);
    });

    const survivors: Feature[] = [];

    const geoJson = L.geoJSON(
      { type: "FeatureCollection", features: sortedFeatures } as unknown as GeoJSON.FeatureCollection,
      {
        style: (feature) => ammFeatureStyle(feature as Feature),
        pointToLayer: (feature, latlng) =>
          L.circleMarker(latlng, ammPointStyle(feature as Feature)),
        onEachFeature: (feature, featureLayer) => {
          attachHoverHandlers(featureLayer, selectedLayersRef, map);
          featureLayer.on("click", (event: L.LeafletMouseEvent) => {
            L.DomEvent.stopPropagation(event);
            toggleSelectionRef.current(featureLayer, feature as Feature);
          });
          if (previousSelected.has(feature as Feature)) {
            selectedLayersRef.current.set(featureLayer, feature as Feature);
            applyHighlightStyle(featureLayer);
            survivors.push(feature as Feature);
          }
        }
      }
    );
    geoJson.eachLayer((child) => baseGroup.addLayer(child));
    baseLayerRef.current = geoJson;

    for (const labelMarker of buildLabelMarkers(visibleFeatures)) {
      labelGroup.addLayer(labelMarker);
    }

    if (isAirportChanged) {
      lastFittedMapDataRef.current = mapData;
      const bounds = baseGroup.getBounds();
      if (bounds.isValid()) {
        map.fitBounds(bounds.pad(0.2));
      }
      if (selectedFeaturesRef.current.length > 0) {
        onSelectionChangeRef.current([]);
      }
    } else if (survivors.length !== selectedFeaturesRef.current.length) {
      onSelectionChangeRef.current(survivors);
    }

    applyLineWeightForZoom(map, baseGroup, selectedLayersRef.current);
  }, [mapData, hiddenLayers]);

  useEffect(() => {
    const map = mapRef.current;
    const baseGroup = baseGroupRef.current;
    if (!map || !baseGroup) {
      return;
    }
    const handler = () => {
      applyLineWeightForZoom(map, baseGroup, selectedLayersRef.current);
      const drawnItems = drawLayerRef.current;
      if (!drawnItems) {
        return;
      }
      if (drawToolActiveRef.current && singleElementSessionRef.current !== "rotate") {
        return;
      }
      applyDrawnLineWeightForZoom(map, drawnItems);
    };
    map.on("zoomend", handler);
    return () => {
      map.off("zoomend", handler);
    };
  }, [mapData]);

  useEffect(() => {
    const drawnItems = drawLayerRef.current;
    const map = mapRef.current;
    if (!drawnItems || !map) {
      return;
    }
    if (drawToolActiveRef.current) {
      return;
    }
    if (layerGroupMatchesFeatures(drawnItems, drawnFeatures)) {
      return;
    }

    drawnItems.clearLayers();
    createDrawnLayersFromFeatures(drawnFeatures).eachLayer((layer) => {
      if (map) {
        prepareDrawnLayer(
          layer,
          map,
          () => applyDrawnFeatures(layerGroupToFeatures(drawnItems)),
          drawToolActiveRef,
          drawnLayerUiRef
        );
      }
      drawnItems.addLayer(layer);
    });
    if (map) {
      applyDrawnLineWeightForZoom(map, drawnItems);
    }
  }, [drawnFeatures]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) {
      return;
    }

    if (overlayLayerRef.current) {
      overlayLayerRef.current.removeFrom(map);
      overlayLayerRef.current = null;
    }

    if (!overlayData) {
      return;
    }

    const overlayLayer = L.geoJSON(overlayData as unknown as GeoJSON.FeatureCollection, {
      style: () => overlayPathStyle(),
      pointToLayer: (_feature, latlng) => L.circleMarker(latlng, overlayPointStyle())
    }).addTo(map);

    overlayLayer.bringToFront();
    overlayLayerRef.current = overlayLayer;
  }, [overlayData]);

  useEffect(() => {
    if (selectedFeatures.length === 0 && selectedLayersRef.current.size > 0) {
      for (const layer of selectedLayersRef.current.keys()) {
        resetLayerHighlight(layer);
      }
      selectedLayersRef.current.clear();
    }
  }, [selectedFeatures]);

  const featureCount = useMemo(
    () => mapData.features.length + drawnFeatures.length,
    [drawnFeatures.length, mapData.features.length]
  );

  return (
    <div className={`map-card${drawToolMode ? " draw-tool-mode-active" : ""}`}>
      <div className="map-toolbar">
        <span className="map-toolbar-stat">
          <span className="map-toolbar-stat-label">地图要素</span>
          <span className="map-toolbar-stat-value">{mapData.features.length}</span>
        </span>
        <span className="map-toolbar-stat">
          <span className="map-toolbar-stat-label">绘制要素</span>
          <span className="map-toolbar-stat-value">{drawnFeatures.length}</span>
        </span>
        <span className="map-toolbar-stat">
          <span className="map-toolbar-stat-label">总计</span>
          <span className="map-toolbar-stat-value">{featureCount}</span>
        </span>
        <button type="button" className="map-toolbar-btn" disabled={!canUndoDrawn} onClick={handleUndoDrawn}>
          上一步
        </button>
        <button type="button" className="map-toolbar-btn" disabled={!canRedoDrawn} onClick={handleRedoDrawn}>
          下一步
        </button>
      </div>
      {drawToolMode && (
        <div
          className={`draw-mode-banner${
            drawToolMode === "delete" ? " draw-mode-banner--delete" : " draw-mode-banner--edit"
          }`}
        >
          <span className="draw-mode-label">
            {drawToolMode === "edit" ? "编辑模式" : "删除模式"}
          </span>
          <span className="draw-mode-hint">
            {drawToolMode === "edit"
              ? "拖动顶点修改图形，完成后保存或取消"
              : "点击图形标记删除，完成后保存或取消"}
          </span>
          <div className="draw-mode-actions">
            {drawToolMode === "delete" && (
              <button type="button" className="draw-mode-btn draw-mode-delete-all" onClick={handleDeleteAllDrawn}>
                全部删除
              </button>
            )}
            <button type="button" className="draw-mode-btn draw-mode-cancel" onClick={handleCancelDrawMode}>
              取消
            </button>
            <button type="button" className="draw-mode-btn draw-mode-save" onClick={handleSaveDrawMode}>
              保存退出
            </button>
          </div>
        </div>
      )}
      <LayerVisibilityControl
        hiddenLayers={hiddenLayers}
        onChange={onHiddenLayersChange}
      />
      <div className="map-stage">
        <div ref={containerRef} className="map-container" />
        {drawnLayerMenu && (
          <div
            className={`drawn-layer-menu drawn-layer-menu--${drawnLayerMenu.placement}`}
            style={{ left: drawnLayerMenu.x, top: drawnLayerMenu.y }}
            onMouseEnter={() => drawnLayerUiRef.current.cancelHideMenu()}
            onMouseLeave={() => drawnLayerUiRef.current.scheduleHideMenu()}
          >
            <button
              type="button"
              className="drawn-layer-menu-btn"
              onClick={() => {
                const layer = hoveredDrawnLayerRef.current;
                if (layer) {
                  handleStartDrawnLayerEdit(layer);
                }
              }}
            >
              编辑
            </button>
            <button
              type="button"
              className="drawn-layer-menu-btn drawn-layer-menu-btn--danger"
              onClick={() => {
                const layer = hoveredDrawnLayerRef.current;
                if (layer) {
                  handleDeleteDrawnLayer(layer);
                }
              }}
            >
              删除
            </button>
            <button
              type="button"
              className="drawn-layer-menu-btn"
              onClick={() => {
                const layer = hoveredDrawnLayerRef.current;
                if (layer) {
                  handleStartDrawnLayerRotate(layer);
                }
              }}
            >
              旋转
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

function LayerVisibilityControl({
  hiddenLayers,
  onChange
}: {
  hiddenLayers: Set<string>;
  onChange: (next: Set<string>) => void;
}) {
  const [open, setOpen] = useState(false);

  const isCategoryOn = (category: AmmLayerCategory) =>
    category.layers.some((layer) => !hiddenLayers.has(layer));

  const allOn = AMM_LAYER_CATEGORIES.every((category) => isCategoryOn(category));
  const noneOn = AMM_LAYER_CATEGORIES.every((category) => !isCategoryOn(category));

  const toggleCategory = (category: AmmLayerCategory) => {
    const next = new Set(hiddenLayers);
    if (isCategoryOn(category)) {
      category.layers.forEach((layer) => next.add(layer));
    } else {
      category.layers.forEach((layer) => next.delete(layer));
    }
    onChange(next);
  };

  const toggleAll = () => {
    if (allOn) {
      const next = new Set<string>();
      AMM_LAYER_CATEGORIES.forEach((category) =>
        category.layers.forEach((layer) => next.add(layer))
      );
      onChange(next);
    } else {
      onChange(new Set());
    }
  };

  return (
    <div className="layer-control" data-open={open ? "true" : "false"}>
      <button
        type="button"
        className="layer-control-toggle"
        onClick={() => setOpen((prev) => !prev)}
      >
        <span>图层</span>
        <span aria-hidden>{open ? "▾" : "▸"}</span>
      </button>
      {open && (
        <div className="layer-control-panel">
          <label className="layer-control-row layer-control-all">
            <input
              type="checkbox"
              checked={allOn}
              ref={(input) => {
                if (input) input.indeterminate = !allOn && !noneOn;
              }}
              onChange={toggleAll}
            />
            <span>全部</span>
          </label>
          <div className="layer-control-divider" />
          {AMM_LAYER_CATEGORIES.map((category) => (
            <label key={category.key} className="layer-control-row">
              <input
                type="checkbox"
                checked={isCategoryOn(category)}
                onChange={() => toggleCategory(category)}
              />
              <span>{category.label}</span>
            </label>
          ))}
        </div>
      )}
    </div>
  );
}

function overlayPathStyle(): L.PathOptions {
  return {
    color: "#9333ea",
    fillColor: "#c084fc",
    fillOpacity: 0.22,
    opacity: 0.95,
    weight: 3,
    dashArray: "6 4",
    interactive: false
  };
}

function overlayPointStyle(): L.CircleMarkerOptions {
  return {
    radius: 5,
    color: "#7e22ce",
    fillColor: "#d8b4fe",
    fillOpacity: 0.9,
    opacity: 0.95,
    weight: 2,
    interactive: false
  };
}

function ensureDrawnFeatureRef(layer: L.Layer) {
  const drawn = layer as L.Layer & {
    feature?: Feature;
    toGeoJSON?: () => Feature;
  };
  if (drawn.feature) {
    if (drawn.feature.properties?.source !== "user-drawn") {
      drawn.feature = {
        ...drawn.feature,
        properties: { ...(drawn.feature.properties ?? {}), source: "user-drawn" }
      };
    }
    return;
  }
  if (typeof drawn.toGeoJSON !== "function") {
    return;
  }
  const fresh = drawn.toGeoJSON();
  drawn.feature = {
    type: "Feature",
    geometry: fresh.geometry,
    properties: { source: "user-drawn" }
  };
}

function layerGroupMatchesFeatures(layerGroup: L.FeatureGroup, features: Feature[]): boolean {
  const current = layerGroupToFeatures(layerGroup);
  if (current.length !== features.length) {
    return false;
  }
  for (let i = 0; i < current.length; i += 1) {
    if (!drawnFeaturesEquivalent(current[i], features[i])) {
      return false;
    }
  }
  return true;
}

function drawnFeaturesEquivalent(left: Feature, right: Feature): boolean {
  if (JSON.stringify(left.geometry) !== JSON.stringify(right.geometry)) {
    return false;
  }
  const leftRadius = left.properties?.radius;
  const rightRadius = right.properties?.radius;
  if (leftRadius !== undefined || rightRadius !== undefined) {
    return leftRadius === rightRadius;
  }
  return true;
}

function createDrawnLayersFromFeatures(features: Feature[]) {
  return L.geoJSON(
    { type: "FeatureCollection", features } as GeoJSON.FeatureCollection,
    {
      style: () => drawnPathStyle(14),
      pointToLayer: (feature, latlng) => {
        const radius = readCircleRadiusMeters(feature.properties);
        if (radius !== null) {
          return L.circle(latlng, {
            radius,
            ...drawnPathStyle(14)
          });
        }
        return L.marker(latlng);
      }
    }
  );
}

function layerToDrawnFeature(layer: L.Layer): Feature {
  if (isDrawnCircle(layer)) {
    const center = layer.getLatLng();
    return {
      type: "Feature",
      geometry: {
        type: "Point",
        coordinates: [center.lng, center.lat]
      },
      properties: {
        source: "user-drawn",
        shape: "circle",
        radius: layer.getRadius()
      }
    };
  }

  const feature = (layer as L.Layer & { toGeoJSON: () => Feature }).toGeoJSON();
  return {
    ...feature,
    properties: {
      ...feature.properties,
      source: "user-drawn"
    }
  };
}

function layerGroupToFeatures(layerGroup: L.FeatureGroup): Feature[] {
  const features: Feature[] = [];
  layerGroup.eachLayer((layer) => {
    features.push(layerToDrawnFeature(layer));
  });

  return features;
}

const DRAWN_BASE_WEIGHT = 3;
const DRAWN_ROTATE_BASE_WEIGHT = 4;
const DRAWN_SCALE_BASE_WEIGHT = 4;

type DrawnStyleMode = "normal" | "rotate" | "scale";
const DRAWN_STYLE_MODE = new WeakMap<L.Layer, DrawnStyleMode>();

function getDrawnLineZoomMultiplier(zoom: number): number {
  if (zoom <= 14) return 1;
  if (zoom <= 15) return 1.12;
  if (zoom <= 16) return 1.28;
  if (zoom <= 17) return 1.48;
  return 1.7;
}

function scaledDrawnWeight(base: number, zoom: number): number {
  return Math.round(base * getDrawnLineZoomMultiplier(zoom) * 10) / 10;
}

function getLayerMapZoom(layer: L.Layer, fallback = 14): number {
  const map = (layer as L.Layer & { _map?: L.Map })._map;
  return map?.getZoom() ?? fallback;
}

function drawnPathStyle(zoom = 14): L.PathOptions {
  return {
    color: "#16a34a",
    fillColor: "#86efac",
    fillOpacity: 0.35,
    weight: scaledDrawnWeight(DRAWN_BASE_WEIGHT, zoom),
    dashArray: undefined
  };
}

function drawnRotateStyle(zoom = 14): L.PathOptions {
  return {
    color: "#2563eb",
    fillColor: "#93c5fd",
    fillOpacity: 0.5,
    weight: scaledDrawnWeight(DRAWN_ROTATE_BASE_WEIGHT, zoom),
    dashArray: "8 4"
  };
}

function drawnScaleStyle(zoom = 14): L.PathOptions {
  return {
    color: "#d97706",
    fillColor: "#fcd34d",
    fillOpacity: 0.5,
    weight: scaledDrawnWeight(DRAWN_SCALE_BASE_WEIGHT, zoom),
    dashArray: "2 6"
  };
}

function applyDrawnLineWeightForZoom(map: L.Map, group: L.FeatureGroup) {
  const zoom = map.getZoom();
  group.eachLayer((layer) => {
    if (!isPath(layer)) {
      return;
    }
    const mode = DRAWN_STYLE_MODE.get(layer) ?? "normal";
    if (mode === "rotate") {
      layer.setStyle(drawnRotateStyle(zoom));
      return;
    }
    if (mode === "scale") {
      layer.setStyle(drawnScaleStyle(zoom));
      return;
    }
    layer.setStyle(drawnPathStyle(zoom));
  });
}

function applyDrawnLayerRotateStyle(layer: L.Layer) {
  if (layer instanceof L.Marker) {
    layer.setOpacity(0.85);
    layer.setZIndexOffset(1000);
    return;
  }
  if (isPath(layer)) {
    DRAWN_STYLE_MODE.set(layer, "rotate");
    layer.setStyle(drawnRotateStyle(getLayerMapZoom(layer)));
    layer.bringToFront();
  }
}

function applyDrawnLayerScaleStyle(layer: L.Layer) {
  if (layer instanceof L.Marker) {
    layer.setOpacity(0.85);
    layer.setZIndexOffset(1000);
    return;
  }
  if (isPath(layer)) {
    DRAWN_STYLE_MODE.set(layer, "scale");
    layer.setStyle(drawnScaleStyle(getLayerMapZoom(layer)));
    layer.bringToFront();
  }
}

function restoreDrawnLayerAppearance(layer: L.Layer) {
  const editable = layer as L.Layer & {
    edited?: boolean;
    options?: Record<string, unknown>;
    editing?: { enabled?: () => boolean; disable?: () => void };
  };

  if (editable.editing?.enabled?.()) {
    editable.editing.disable?.();
  }

  editable.edited = false;
  if (editable.options) {
    delete editable.options.editing;
    delete editable.options.original;
    delete editable.options.previousOptions;
  }

  if (layer instanceof L.Marker) {
    layer.setOpacity(1);
    layer.setZIndexOffset(0);
    return;
  }

  if (isPath(layer)) {
    DRAWN_STYLE_MODE.set(layer, "normal");
    clearDrawnLayerRotateCursor(layer);
    layer.setStyle(drawnPathStyle(getLayerMapZoom(layer)));
  }
}

function clearDrawnLayerEditState(layer: L.Layer) {
  const editable = layer as L.Layer & {
    edited?: boolean;
    options?: Record<string, unknown>;
    editing?: { enabled?: () => boolean };
  };
  if (editable.editing?.enabled?.()) {
    return;
  }
  restoreDrawnLayerAppearance(layer);
}

interface AmmStyleSpec {
  pane: string;
  priority: number;
  style?: L.PathOptions;
  point?: L.CircleMarkerOptions;
}

const AMM_PANE_AUX = "amm-pane-aux";
const AMM_PANE_BACKGROUND = "amm-pane-background";
const AMM_PANE_OVERLAY = "amm-pane-overlay";
const AMM_PANE_STRIP = "amm-pane-strip";
const AMM_PANE_RESTRICTED = "amm-pane-restricted";
const AMM_PANE_APRON = "amm-pane-apron";
const AMM_PANE_TAXIWAY = "amm-pane-taxiway";
const AMM_PANE_RUNWAY = "amm-pane-runway";
const AMM_PANE_MARKING = "amm-pane-marking";
const AMM_PANE_LINE = "amm-pane-line";
const AMM_PANE_HOTSPOT = "amm-pane-hotspot";
const AMM_PANE_STRUCTURE = "amm-pane-structure";
const AMM_PANE_POINT = "amm-pane-point";

const AMM_PANE_Z_INDEX: Array<[string, number]> = [
  [AMM_PANE_AUX, 340],
  [AMM_PANE_BACKGROUND, 350],
  [AMM_PANE_OVERLAY, 355],
  [AMM_PANE_STRIP, 360],
  [AMM_PANE_RESTRICTED, 370],
  [AMM_PANE_APRON, 380],
  [AMM_PANE_TAXIWAY, 385],
  [AMM_PANE_RUNWAY, 390],
  [AMM_PANE_MARKING, 400],
  [AMM_PANE_HOTSPOT, 410],
  [AMM_PANE_STRUCTURE, 420],
  [AMM_PANE_LINE, 440],
  [AMM_PANE_POINT, 460]
];

const AMM_TOLERANCE_PANES = new Set([AMM_PANE_LINE, AMM_PANE_POINT]);

function setupAmmPanes(map: L.Map) {
  for (const [name, zIndex] of AMM_PANE_Z_INDEX) {
    let pane = map.getPane(name);
    if (!pane) {
      pane = map.createPane(name);
    }
    pane.style.zIndex = String(zIndex);
    pane.style.pointerEvents = "auto";
    L.svg({ pane: name, tolerance: AMM_TOLERANCE_PANES.has(name) ? 10 : 0 }).addTo(map);
  }
}

function getAmmStyleSpec(layerName: string): AmmStyleSpec {
  switch (layerName) {
    case "clearway_region":
      return {
        pane: AMM_PANE_AUX,
        priority: -3,
        style: {
          color: "#94a3b8",
          fillColor: "#e2e8f0",
          fillOpacity: 0.45,
          opacity: 0.55,
          weight: 0.7,
          dashArray: "4 3",
          interactive: false
        }
      };
    case "stopway_region":
      return {
        pane: AMM_PANE_AUX,
        priority: -2,
        style: {
          color: "#475569",
          fillColor: "#475569",
          fillOpacity: 0.55,
          opacity: 0.9,
          weight: 0.7,
          interactive: false
        }
      };
    case "runwayendsafetyarea_region":
      return {
        pane: AMM_PANE_AUX,
        priority: -1,
        style: {
          color: "#0f766e",
          fillColor: "#a7f3d0",
          fillOpacity: 0.4,
          opacity: 0.8,
          weight: 0.7,
          interactive: false
        }
      };
    case "constructionarea_region":
      return {
        pane: AMM_PANE_HOTSPOT,
        priority: 19,
        style: {
          color: "#ea580c",
          fillColor: "#fdba74",
          fillOpacity: 0.4,
          opacity: 1,
          weight: 1.6,
          dashArray: "6 3"
        }
      };
    case "frequencyarea_region":
      return {
        pane: AMM_PANE_OVERLAY,
        priority: 1,
        style: {
          color: "#6366f1",
          fillColor: "#a5b4fc",
          fillOpacity: 0.18,
          opacity: 0.6,
          weight: 0.8,
          dashArray: "4 3",
          interactive: false
        }
      };
    case "frequencyarea_polyline":
      return {
        pane: AMM_PANE_OVERLAY,
        priority: 2,
        style: {
          color: "#6366f1",
          opacity: 0.7,
          weight: 0.8,
          dashArray: "4 3",
          interactive: false
        }
      };
    case "frequencyareatext_polyline":
      return {
        pane: AMM_PANE_OVERLAY,
        priority: 3,
        style: { color: "#6366f1", opacity: 0, weight: 0, interactive: false }
      };
    case "route_polyline":
      return {
        pane: AMM_PANE_OVERLAY,
        priority: 4,
        style: {
          color: "#a855f7",
          opacity: 0.6,
          weight: 1,
          dashArray: "6 3",
          interactive: false
        }
      };
    case "standardtaxiroute_polyline":
      return {
        pane: AMM_PANE_OVERLAY,
        priority: 5,
        style: {
          color: "#14b8a6",
          opacity: 0.65,
          weight: 1.1,
          dashArray: "6 3",
          interactive: false
        }
      };
    case "taxiwaycenterline2_polyline":
      return {
        pane: AMM_PANE_LINE,
        priority: 11,
        style: { color: "#fde047", opacity: 0.85, weight: 1.2, dashArray: "4 2" }
      };
    case "airportarea_region":
      return {
        pane: AMM_PANE_BACKGROUND,
        priority: 0,
        style: {
          color: "#94a3b8",
          fillColor: "#f8fafc",
          fillOpacity: 0.55,
          opacity: 0.5,
          weight: 1,
          interactive: false
        }
      };
    case "airportmovementarea_region":
      return {
        pane: AMM_PANE_BACKGROUND,
        priority: 1,
        style: {
          color: "#94a3b8",
          fillColor: "#e2e8f0",
          fillOpacity: 0.7,
          opacity: 0.6,
          weight: 1,
          interactive: false
        }
      };
    case "runwaystrip_region":
      return {
        pane: AMM_PANE_STRIP,
        priority: 2,
        style: {
          color: "#94a3b8",
          fillColor: "#cbd5e1",
          fillOpacity: 0.55,
          opacity: 0.7,
          weight: 0.8
        }
      };
    case "instrumentlandingsystem_region":
      return {
        pane: AMM_PANE_RESTRICTED,
        priority: 3,
        style: {
          color: "#6366f1",
          fillColor: "#a5b4fc",
          fillOpacity: 0.18,
          opacity: 0.8,
          weight: 1,
          dashArray: "4 3"
        }
      };
    case "apronelement_region":
      return {
        pane: AMM_PANE_APRON,
        priority: 4,
        style: {
          color: "#64748b",
          fillColor: "#d6dee9",
          fillOpacity: 0.95,
          opacity: 0.9,
          weight: 0.6
        }
      };
    case "taxiwayelement_region":
      return {
        pane: AMM_PANE_TAXIWAY,
        priority: 5,
        style: {
          color: "#475569",
          fillColor: "#b6c2d2",
          fillOpacity: 0.95,
          opacity: 0.9,
          weight: 0.7
        }
      };
    case "runwayelement_region":
      return {
        pane: AMM_PANE_RUNWAY,
        priority: 6,
        style: {
          color: "#0f172a",
          fillColor: "#1f2937",
          fillOpacity: 1,
          opacity: 1,
          weight: 1
        }
      };
    case "runwaydisplacedarea_region":
      return {
        pane: AMM_PANE_RUNWAY,
        priority: 7,
        style: {
          color: "#0f172a",
          fillColor: "#374151",
          fillOpacity: 0.95,
          opacity: 1,
          weight: 0.8
        }
      };
    case "runwaymarking_region":
      return {
        pane: AMM_PANE_MARKING,
        priority: 8,
        style: {
          color: "#f8fafc",
          fillColor: "#f8fafc",
          fillOpacity: 1,
          opacity: 1,
          weight: 0.5
        }
      };
    case "touchdownandliftoffarea_region":
    case "touchdownliftoffarea_region":
      return {
        pane: AMM_PANE_MARKING,
        priority: 9,
        style: {
          color: "#f8fafc",
          fillColor: "#f8fafc",
          fillOpacity: 0.8,
          opacity: 1,
          weight: 0.6
        }
      };
    case "taxiwayintersectionmarking_polyline":
      return {
        pane: AMM_PANE_LINE,
        priority: 10,
        style: {
          color: "#facc15",
          opacity: 0.9,
          weight: 1.2
        }
      };
    case "taxiwaycenterline_polyline":
      return {
        pane: AMM_PANE_LINE,
        priority: 11,
        style: { color: "#facc15", opacity: 1, weight: 1.6 }
      };
    case "taxiwayguidanceline_polyline":
      return {
        pane: AMM_PANE_LINE,
        priority: 12,
        style: { color: "#facc15", opacity: 0.9, weight: 1.4, dashArray: "5 3" }
      };
    case "standguidanceline_polyline":
      return {
        pane: AMM_PANE_LINE,
        priority: 13,
        style: { color: "#eab308", opacity: 1, weight: 1.2 }
      };
    case "taxiwayholdingposition_polyline":
      return {
        pane: AMM_PANE_LINE,
        priority: 14,
        style: { color: "#facc15", opacity: 1, weight: 2.6, dashArray: "4 3" }
      };
    case "paintedcenterline_polyline":
    case "runwaypaintedcenterline_polyline":
      return {
        pane: AMM_PANE_LINE,
        priority: 15,
        style: { color: "#f8fafc", opacity: 1, weight: 2 }
      };
    case "painteddelayline_polyline":
      return {
        pane: AMM_PANE_LINE,
        priority: 16,
        style: { color: "#fbbf24", opacity: 1, weight: 1.8, dashArray: "6 3" }
      };
    case "lowvisibilitytaxiline_polyline":
      return {
        pane: AMM_PANE_LINE,
        priority: 17,
        style: { color: "#22c55e", opacity: 1, weight: 1.6, dashArray: "5 3" }
      };
    case "aerodromesurfacelighting_polyline":
      return {
        pane: AMM_PANE_LINE,
        priority: 18,
        style: { color: "#fde047", opacity: 0.5, weight: 0.6, interactive: false }
      };
    case "taxiwaycenterlinetext_polyline":
    case "taxiwaycenterlinetext2_polyline":
      return {
        pane: AMM_PANE_LINE,
        priority: 19,
        style: { color: "#f59e0b", opacity: 0, weight: 0, interactive: false }
      };
    case "hotspot_region":
      return {
        pane: AMM_PANE_HOTSPOT,
        priority: 20,
        style: {
          color: "#dc2626",
          fillColor: "#fca5a5",
          fillOpacity: 0.35,
          opacity: 1,
          weight: 1.5
        }
      };
    case "restrictedarea_region":
      return {
        pane: AMM_PANE_HOTSPOT,
        priority: 21,
        style: {
          color: "#ea580c",
          fillColor: "#fdba74",
          fillOpacity: 0.22,
          opacity: 1,
          weight: 1.4,
          dashArray: "5 3"
        }
      };
    case "prohibitionmark_region":
      return {
        pane: AMM_PANE_HOTSPOT,
        priority: 22,
        style: {
          color: "#b91c1c",
          fillColor: "#dc2626",
          fillOpacity: 0.55,
          opacity: 1,
          weight: 1.5
        }
      };
    case "verticalpolygonalstructure_region":
      return {
        pane: AMM_PANE_STRUCTURE,
        priority: 23,
        style: {
          color: "#475569",
          fillColor: "#94a3b8",
          fillOpacity: 0.6,
          opacity: 0.9,
          weight: 0.7
        }
      };
    case "parkingstandlocation_point":
      return {
        pane: AMM_PANE_POINT,
        priority: 30,
        point: { radius: 2.5, color: "#0f172a", fillColor: "#fde047", fillOpacity: 1, weight: 0.8 }
      };
    case "aerodromereferencepoint_point":
      return {
        pane: AMM_PANE_POINT,
        priority: 31,
        point: { radius: 6, color: "#0f172a", fillColor: "#fbbf24", fillOpacity: 1, weight: 2 }
      };
    case "runwaycenterlinepoint_point":
      return {
        pane: AMM_PANE_POINT,
        priority: 32,
        point: { radius: 1.5, color: "#f8fafc", fillColor: "#f8fafc", fillOpacity: 1, weight: 0 }
      };
    case "runwaythreshold_point":
    case "runwaynode_point":
      return {
        pane: AMM_PANE_POINT,
        priority: 33,
        point: {
          radius: 0,
          color: "transparent",
          fillColor: "transparent",
          fillOpacity: 0,
          weight: 0,
          opacity: 0,
          interactive: false
        }
      };
    case "aerodromesurfacelighting_point":
      return {
        pane: AMM_PANE_POINT,
        priority: 34,
        point: { radius: 1, color: "#fde047", fillColor: "#fde047", fillOpacity: 0.8, weight: 0, interactive: false }
      };
    case "verticalpointstructure_point":
      return {
        pane: AMM_PANE_POINT,
        priority: 35,
        point: { radius: 3, color: "#94a3b8", fillColor: "#cbd5e1", fillOpacity: 0.9, weight: 0.8 }
      };
    default:
      return {
        pane: AMM_PANE_STRUCTURE,
        priority: 50,
        style: { color: "#94a3b8", weight: 1, fillColor: "#cbd5e1", fillOpacity: 0.18, opacity: 0.6 },
        point: { radius: 2, color: "#2563eb", fillColor: "#60a5fa", fillOpacity: 0.7, weight: 1 }
      };
  }
}

function getLayerPriority(feature: Feature): number {
  return getAmmStyleSpec(String(feature.properties.layer ?? "").toLowerCase()).priority;
}

function ammFeatureStyle(feature: Feature | undefined): L.PathOptions {
  const spec = getAmmStyleSpec(String(feature?.properties.layer ?? "").toLowerCase());
  return { pane: spec.pane, ...(spec.style ?? {}) };
}

function ammPointStyle(feature: Feature | undefined): L.CircleMarkerOptions {
  const spec = getAmmStyleSpec(String(feature?.properties.layer ?? "").toLowerCase());
  return { pane: spec.pane, ...(spec.point ?? { radius: 2, color: "#2563eb", fillColor: "#60a5fa", fillOpacity: 0.7, weight: 1 }) };
}

interface AmmLabel {
  position: L.LatLngExpression;
  text: string;
  className: string;
}

function buildLabelMarkers(features: Feature[]): L.Marker[] {
  return collectAmmLabels(features).map((item) =>
    L.marker(item.position, {
      interactive: false,
      keyboard: false,
      icon: L.divIcon({
        className: "amm-label-anchor",
        iconSize: [0, 0],
        iconAnchor: [0, 0],
        html: `<span class="${item.className}">${escapeHtml(item.text)}</span>`
      })
    })
  );
}

function collectAmmLabels(features: Feature[]): AmmLabel[] {
  return [
    ...collectRunwayLabels(features),
    ...collectHotspotLabels(features),
    ...collectTaxiwayLabels(features),
    ...collectStandLabels(features),
    ...collectApronLabels(features)
  ];
}

function collectRunwayLabels(features: Feature[]): AmmLabel[] {
  const seen = new Set<string>();
  const labels: AmmLabel[] = [];

  for (const feature of features) {
    const layerName = String(feature.properties.layer ?? "").toLowerCase();
    if (layerName !== "runwaythreshold_point") {
      continue;
    }

    const text = readStringProp(feature, ["idthr", "IDTHR", "LABEL"]);
    if (!text) {
      continue;
    }

    if (seen.has(text)) {
      continue;
    }
    seen.add(text);

    const position = getPointPosition(feature) ?? getBoundsCenter(feature);
    if (!position) {
      continue;
    }

    labels.push({ position, text, className: "amm-label amm-label-runway" });
  }

  return labels;
}

function collectHotspotLabels(features: Feature[]): AmmLabel[] {
  const seen = new Set<string>();
  const labels: AmmLabel[] = [];
  let index = 0;

  for (const feature of features) {
    const layerName = String(feature.properties.layer ?? "").toLowerCase();
    if (layerName !== "hotspot_region") {
      continue;
    }

    const id = String(
      feature.properties.idnumber ?? feature.properties.IDNUMBER ?? `${index}`
    );
    if (seen.has(id)) {
      continue;
    }
    seen.add(id);
    index += 1;

    const position = getBoundsCenter(feature);
    if (!position) {
      continue;
    }

    labels.push({
      position,
      text: `HS${index}`,
      className: "amm-label amm-label-hotspot"
    });
  }

  return labels;
}

function collectTaxiwayLabels(features: Feature[]): AmmLabel[] {
  const seen = new Set<string>();
  const labels: AmmLabel[] = [];

  for (const feature of features) {
    const layerName = String(feature.properties.layer ?? "").toLowerCase();
    if (!layerName.includes("taxiwaycenterlinetext")) {
      continue;
    }

    const text = readStringProp(feature, ["idlin", "IDLIN", "LABEL"]);
    if (!text) {
      continue;
    }

    if (seen.has(text)) {
      continue;
    }
    seen.add(text);

    const position = getLineMidpoint(feature);
    if (!position) {
      continue;
    }

    labels.push({ position, text, className: "amm-label amm-label-taxiway" });
  }

  return labels;
}

function collectStandLabels(features: Feature[]): AmmLabel[] {
  const seen = new Set<string>();
  const labels: AmmLabel[] = [];

  for (const feature of features) {
    const layerName = String(feature.properties.layer ?? "").toLowerCase();
    if (layerName !== "parkingstandlocation_point") {
      continue;
    }

    const text = readStringProp(feature, ["idstd", "IDSTD", "LABEL"]);
    if (!text) {
      continue;
    }

    if (seen.has(text)) {
      continue;
    }
    seen.add(text);

    const position = getPointPosition(feature) ?? getBoundsCenter(feature);
    if (!position) {
      continue;
    }

    labels.push({ position, text, className: "amm-label amm-label-stand" });
  }

  return labels;
}

function collectApronLabels(features: Feature[]): AmmLabel[] {
  const seen = new Set<string>();
  const labels: AmmLabel[] = [];

  for (const feature of features) {
    const layerName = String(feature.properties.layer ?? "").toLowerCase();
    if (layerName !== "apronelement_region") {
      continue;
    }

    const raw = readStringProp(feature, ["idapron", "IDAPRON", "LABEL"]);
    if (!raw) {
      continue;
    }

    const text = raw.replace(/^APRON\s+/i, "");
    if (seen.has(text)) {
      continue;
    }
    seen.add(text);

    const position = getBoundsCenter(feature);
    if (!position) {
      continue;
    }

    labels.push({ position, text, className: "amm-label" });
  }

  return labels;
}

function readStringProp(feature: Feature, keys: string[]): string | undefined {
  for (const key of keys) {
    const value = feature.properties[key];
    if (typeof value === "string" && value.trim()) {
      return value.trim();
    }
    if (typeof value === "number") {
      return String(value);
    }
  }
  return undefined;
}

function getLineMidpoint(feature: Feature): L.LatLngExpression | undefined {
  const coords = collectCoordinates(feature.geometry.coordinates);
  if (!coords.length) {
    return undefined;
  }
  const middle = coords[Math.floor(coords.length / 2)];
  return [middle[1], middle[0]];
}

function getPointPosition(feature: Feature): L.LatLngExpression | undefined {
  if (feature.geometry.type !== "Point") {
    return undefined;
  }
  const [lng, lat] = feature.geometry.coordinates as [number, number];
  return [lat, lng];
}

function getBoundsCenter(feature: Feature): L.LatLngExpression | undefined {
  const coords = collectCoordinates(feature.geometry.coordinates);
  if (!coords.length) {
    return undefined;
  }

  let minLng = Number.POSITIVE_INFINITY;
  let maxLng = Number.NEGATIVE_INFINITY;
  let minLat = Number.POSITIVE_INFINITY;
  let maxLat = Number.NEGATIVE_INFINITY;

  for (const [lng, lat] of coords) {
    if (lng < minLng) minLng = lng;
    if (lng > maxLng) maxLng = lng;
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
  }

  return [(minLat + maxLat) / 2, (minLng + maxLng) / 2];
}

function collectCoordinates(value: unknown): Array<[number, number]> {
  if (!Array.isArray(value)) {
    return [];
  }

  if (typeof value[0] === "number" && typeof value[1] === "number") {
    return [[value[0], value[1]]];
  }

  return value.flatMap((item) => collectCoordinates(item));
}

function escapeHtml(value: string) {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

function attachSingleElementClickAway(
  map: L.Map,
  layer: L.Layer,
  onSave: () => void
): () => void {
  let armed = false;
  const armTimer = window.setTimeout(() => {
    armed = true;
  }, 0);

  const onClickCapture = (event: MouseEvent) => {
    if (!armed) {
      return;
    }
    const target = event.target as Element;
    if (target.closest(".drawn-layer-menu")) {
      return;
    }
    if (target.closest(".leaflet-editing-icon")) {
      return;
    }

    const path = (layer as L.Path & { _path?: SVGElement })._path;
    if (path && (target === path || path.contains(target))) {
      return;
    }

    if (layer instanceof L.Marker) {
      const icon = (layer as L.Marker & { _icon?: HTMLElement })._icon;
      if (icon && (target === icon || icon.contains(target))) {
        return;
      }
    }

    onSave();
  };

  map.getContainer().addEventListener("click", onClickCapture, true);
  return () => {
    window.clearTimeout(armTimer);
    map.getContainer().removeEventListener("click", onClickCapture, true);
  };
}

function isInteractionOnDrawnLayer(event: L.LeafletMouseEvent, layer: L.Layer): boolean {
  const target = event.originalEvent.target as Element;
  if (target.closest(".leaflet-editing-icon")) {
    return true;
  }

  const path = (layer as L.Path & { _path?: SVGElement })._path;
  if (path && (target === path || path.contains(target))) {
    return true;
  }

  if (layer instanceof L.Marker) {
    const icon = (layer as L.Marker & { _icon?: HTMLElement })._icon;
    if (icon && (target === icon || icon.contains(target))) {
      return true;
    }
  }

  return false;
}

function prepareDrawnLayer(
  layer: L.Layer,
  map: L.Map,
  onCommit: () => void,
  drawToolActiveRef: { current: boolean },
  drawnLayerUiRef: { current: DrawnLayerUiHandlers }
) {
  ensureDrawnFeatureRef(layer);
  DRAWN_STYLE_MODE.set(layer, "normal");
  attachDrawnLayerHandlers(layer, map, drawnLayerUiRef);
  enableLayerDragging(layer, map, onCommit, drawToolActiveRef);
}

function attachDrawnLayerHandlers(
  layer: L.Layer,
  map: L.Map,
  drawnLayerUiRef: { current: DrawnLayerUiHandlers }
) {
  layer.on("mouseover", () => {
    if (!drawnLayerUiRef.current.canShowMenu()) {
      return;
    }
    drawnLayerUiRef.current.cancelHideMenu();
    if (layer instanceof L.Marker) {
      layer.setOpacity(0.72);
    } else {
      applyLineWeightForLayer(layer, map.getZoom());
      applyHoverStyle(layer);
    }
    const position = getLayerMenuPosition(layer, map);
    if (position) {
      drawnLayerUiRef.current.showMenu(layer, position);
    }
  });

  layer.on("mouseout", () => {
    if (layer instanceof L.Marker) {
      layer.setOpacity(1);
    } else {
      resetLayerHighlight(layer);
      applyLineWeightForLayer(layer, map.getZoom());
    }
    drawnLayerUiRef.current.scheduleHideMenu();
  });
}

function getLayerContainerBounds(layer: L.Layer, map: L.Map): L.Bounds | null {
  if (layer instanceof L.Marker) {
    const icon = (layer as L.Marker & { _icon?: HTMLElement })._icon;
    if (icon) {
      const iconRect = icon.getBoundingClientRect();
      const mapRect = map.getContainer().getBoundingClientRect();
      return L.bounds(
        L.point(iconRect.left - mapRect.left, iconRect.top - mapRect.top),
        L.point(iconRect.right - mapRect.left, iconRect.bottom - mapRect.top)
      );
    }
    const point = map.latLngToContainerPoint(layer.getLatLng());
    return L.bounds(point.subtract(L.point(10, 10)), point.add(L.point(10, 10)));
  }

  if ("getBounds" in layer) {
    const bounds = (layer as L.Polyline).getBounds();
    if (bounds.isValid()) {
      const northWest = map.latLngToContainerPoint(bounds.getNorthWest());
      const southEast = map.latLngToContainerPoint(bounds.getSouthEast());
      return L.bounds(northWest, southEast);
    }
  }

  return null;
}

function getLayerMenuPosition(layer: L.Layer, map: L.Map): DrawnLayerMenuPosition | null {
  const bounds = getLayerContainerBounds(layer, map);
  if (!bounds || !bounds.isValid()) {
    return null;
  }

  const min = bounds.getTopLeft();
  const max = bounds.getBottomRight();
  const gap = 12;
  const menuHeight = 36;
  const menuWidth = 168;
  const mapSize = map.getSize();
  const width = max.x - min.x;
  const height = max.y - min.y;
  const centerX = min.x + width / 2;
  const centerY = min.y + height / 2;

  const fitsAbove = min.y - menuHeight - gap >= 8;
  const fitsBelow = max.y + menuHeight + gap <= mapSize.y - 8;
  const fitsRight = max.x + menuWidth + gap <= mapSize.x - 8;

  if (fitsAbove) {
    return { x: centerX, y: min.y, placement: "top" };
  }
  if (fitsBelow) {
    return { x: centerX, y: max.y, placement: "bottom" };
  }
  if (fitsRight) {
    return { x: max.x, y: centerY, placement: "right" };
  }

  return { x: centerX, y: min.y, placement: "top" };
}

function getLayerLatLngCenter(layer: L.Layer): L.LatLng | null {
  if (layer instanceof L.Marker || isDrawnCircle(layer)) {
    return layer.getLatLng();
  }
  if ("getBounds" in layer) {
    const bounds = (layer as L.Polyline).getBounds();
    if (bounds.isValid()) {
      return bounds.getCenter();
    }
  }
  return null;
}

function backupLayerGeometry(layer: L.Layer): LayerGeometryBackup {
  if (isDrawnCircle(layer)) {
    return { latlng: L.latLng(layer.getLatLng()), radius: layer.getRadius() };
  }
  if (layer instanceof L.Marker) {
    return { latlng: L.latLng(layer.getLatLng()) };
  }
  if (isPolylineLike(layer)) {
    return { latlngs: cloneLatLngs(layer.getLatLngs()) };
  }
  return {};
}

function restoreLayerGeometry(layer: L.Layer, backup: LayerGeometryBackup) {
  if (isDrawnCircle(layer) && backup.latlng && backup.radius !== undefined) {
    layer.setLatLng(backup.latlng);
    layer.setRadius(backup.radius);
    return;
  }
  if (layer instanceof L.Marker && backup.latlng) {
    layer.setLatLng(backup.latlng);
    return;
  }
  if (isPolylineLike(layer) && backup.latlngs) {
    layer.setLatLngs(backup.latlngs as L.LatLng[] | L.LatLng[][] | L.LatLng[][][]);
    layer.redraw();
  }
}

function enableSingleLayerEdit(layer: L.Layer): boolean {
  const editable = layer as L.Layer & {
    edited?: boolean;
    editing?: { enable: () => void; enabled?: () => boolean };
    options?: Record<string, unknown>;
  };
  if (!editable.editing) {
    return false;
  }

  clearDrawnLayerEditState(layer);

  if (isPath(layer)) {
    const baseStyle = drawnPathStyle(getLayerMapZoom(layer));
    editable.options = {
      ...editable.options,
      ...baseStyle,
      original: { ...layer.options, ...baseStyle },
      editing: {
        ...baseStyle,
        dashArray: "10, 10",
        fill: true,
        fillColor: "#fe57a1",
        fillOpacity: 0.1,
        maintainColor: false
      }
    };
  }

  editable.edited = false;

  // leaflet-draw 的 L.Edit.Poly 在初始化时执行 `this.latlngs = [poly._latlngs]`
  // 保存的是引用。拖拽时 setLatLngs() 会替换 poly._latlngs 为新数组，
  // 但 editing.latlngs[0] 仍指向旧数组，enable() 时用旧坐标创建顶点标记。
  // 需要将 editing.latlngs[0] 更新为当前的 _latlngs，并清掉旧的 _verticesHandlers。
  const editHandler = editable.editing as {
    latlngs?: unknown[];
    _verticesHandlers?: Array<{
      _markerGroup?: L.LayerGroup;
      _markers?: unknown[];
      disable?: () => void;
    }>;
  };
  const polyLayer = layer as L.Layer & { _latlngs?: unknown };
  if (editHandler.latlngs && polyLayer._latlngs !== undefined) {
    editHandler.latlngs[0] = polyLayer._latlngs;
  }
  if (editHandler._verticesHandlers) {
    for (const handler of editHandler._verticesHandlers) {
      handler.disable?.();
      if (handler._markerGroup) {
        handler._markerGroup.clearLayers();
        handler._markerGroup = undefined;
      }
      if (handler._markers) {
        handler._markers = [];
      }
    }
    editHandler._verticesHandlers = [];
  }

  editable.editing.enable();
  return true;
}

function rotateLatLng(latlng: L.LatLng, center: L.LatLng, angleRad: number, map: L.Map): L.LatLng {
  const point = map.latLngToContainerPoint(latlng);
  const centerPoint = map.latLngToContainerPoint(center);
  const dx = point.x - centerPoint.x;
  const dy = point.y - centerPoint.y;
  const cos = Math.cos(angleRad);
  const sin = Math.sin(angleRad);
  const rotated = L.point(centerPoint.x + dx * cos - dy * sin, centerPoint.y + dx * sin + dy * cos);
  return map.containerPointToLatLng(rotated);
}

function applyLayerRotation(
  layer: L.Layer,
  center: L.LatLng,
  angleRad: number,
  map: L.Map,
  original: LayerGeometryBackup
) {
  if (layer instanceof L.Marker && original.latlng) {
    layer.setLatLng(rotateLatLng(original.latlng, center, angleRad, map));
    return;
  }
  if (isDrawnCircle(layer) && original.latlng) {
    layer.setLatLng(rotateLatLng(original.latlng, center, angleRad, map));
    return;
  }
  if (isPolylineLike(layer) && original.latlngs) {
    layer.setLatLngs(
      rotateLatLngs(original.latlngs, center, angleRad, map) as L.LatLng[] | L.LatLng[][] | L.LatLng[][][]
    );
    layer.redraw();
  }
}

function rotateLatLngs(latLngs: unknown, center: L.LatLng, angleRad: number, map: L.Map): unknown {
  if (Array.isArray(latLngs)) {
    return latLngs.map((item) => rotateLatLngs(item, center, angleRad, map));
  }
  if (latLngs instanceof L.LatLng) {
    return rotateLatLng(latLngs, center, angleRad, map);
  }
  return latLngs;
}

function scaleLatLng(latlng: L.LatLng, center: L.LatLng, scaleFactor: number, map: L.Map): L.LatLng {
  const point = map.latLngToContainerPoint(latlng);
  const centerPoint = map.latLngToContainerPoint(center);
  const dx = point.x - centerPoint.x;
  const dy = point.y - centerPoint.y;
  const scaled = L.point(centerPoint.x + dx * scaleFactor, centerPoint.y + dy * scaleFactor);
  return map.containerPointToLatLng(scaled);
}

function scaleLatLngs(latLngs: unknown, center: L.LatLng, scaleFactor: number, map: L.Map): unknown {
  if (Array.isArray(latLngs)) {
    return latLngs.map((item) => scaleLatLngs(item, center, scaleFactor, map));
  }
  if (latLngs instanceof L.LatLng) {
    return scaleLatLng(latLngs, center, scaleFactor, map);
  }
  return latLngs;
}

function enableLayerDragging(
  layer: L.Layer,
  map: L.Map,
  onDragEnd: () => void,
  drawToolActiveRef: { current: boolean }
) {
  const markerLayer = layer as L.Layer & {
    dragging?: {
      enable: () => void;
    };
  };

  if (markerLayer.dragging) {
    markerLayer.dragging.enable();
    layer.on("dragend", onDragEnd);
    return;
  }

  if (isPolylineLike(layer)) {
    enablePathDrag(layer, map, onDragEnd, drawToolActiveRef);
    return;
  }

  if (isDrawnCircle(layer)) {
    enableCircleDrag(layer, map, onDragEnd, drawToolActiveRef);
  }
}

const DRAWN_BORDER_HIT_PX = 10;
const DRAWN_SCALE_MIN = 0.15;

type DrawnInteractionCursor = "scale" | "move" | "rotate" | null;
type RotateCursorState = "none" | "hover" | "dragging";

function updateRotateCursor(map: L.Map, layer: L.Layer | null, state: RotateCursorState) {
  const container = map.getContainer();
  container.classList.remove("drawn-cursor-rotate", "drawn-cursor-rotate-active");

  if (layer) {
    clearDrawnLayerRotateCursor(layer);
  }

  if (state === "none" || !layer) {
    return;
  }

  const className = state === "dragging" ? "drawn-cursor-rotate-active" : "drawn-cursor-rotate";
  container.classList.add(className);

  if (isPath(layer)) {
    const path = layer.getElement() as SVGElement | undefined;
    path?.classList.add(className);
  }
}

function clearDrawnLayerRotateCursor(layer: L.Layer) {
  if (!isPath(layer)) {
    return;
  }
  const path = layer.getElement() as SVGElement | undefined;
  path?.classList.remove("drawn-cursor-rotate", "drawn-cursor-rotate-active");
}

function setDrawnInteractionCursor(
  layer: L.Layer,
  map: L.Map,
  cursor: DrawnInteractionCursor
) {
  const container = map.getContainer();
  container.classList.remove("drawn-cursor-scale", "drawn-cursor-move");

  if (isPath(layer)) {
    const path = (layer as L.Path & { _path?: SVGElement })._path;
    path?.classList.remove("drawn-cursor-scale", "drawn-cursor-move");
    if (cursor === "scale") {
      path?.classList.add("drawn-cursor-scale");
      container.classList.add("drawn-cursor-scale");
    } else if (cursor === "move") {
      path?.classList.add("drawn-cursor-move");
      container.classList.add("drawn-cursor-move");
    }
  } else if (cursor === "scale") {
    container.classList.add("drawn-cursor-scale");
  } else if (cursor === "move") {
    container.classList.add("drawn-cursor-move");
  }
}

function pointToSegmentDistance(point: L.Point, start: L.Point, end: L.Point): number {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const lengthSq = dx * dx + dy * dy;
  if (lengthSq === 0) {
    return Math.hypot(point.x - start.x, point.y - start.y);
  }
  let t = ((point.x - start.x) * dx + (point.y - start.y) * dy) / lengthSq;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(point.x - (start.x + t * dx), point.y - (start.y + t * dy));
}

function forEachLatLngRing(
  layer: L.Polyline | L.Polygon,
  callback: (ring: L.LatLng[], closed: boolean) => void
) {
  const latlngs = layer.getLatLngs();
  const closed = layer instanceof L.Polygon;

  if (latlngs instanceof L.LatLng || (Array.isArray(latlngs) && latlngs[0] instanceof L.LatLng)) {
    callback(latlngs as L.LatLng[], closed);
    return;
  }

  if (!Array.isArray(latlngs)) {
    return;
  }

  for (const item of latlngs) {
    if (Array.isArray(item) && item[0] instanceof L.LatLng) {
      callback(item as L.LatLng[], closed);
      continue;
    }
    if (Array.isArray(item)) {
      for (const ring of item) {
        if (Array.isArray(ring) && ring[0] instanceof L.LatLng) {
          callback(ring as L.LatLng[], closed);
        }
      }
    }
  }
}

function collectStrokeSegments(layer: L.Polyline | L.Polygon, map: L.Map): Array<[L.Point, L.Point]> {
  const segments: Array<[L.Point, L.Point]> = [];

  forEachLatLngRing(layer, (ring, closed) => {
    if (ring.length < 2) {
      return;
    }
    for (let index = 0; index < ring.length - 1; index += 1) {
      segments.push([
        map.latLngToContainerPoint(ring[index]),
        map.latLngToContainerPoint(ring[index + 1])
      ]);
    }
    if (closed && ring.length > 2) {
      segments.push([
        map.latLngToContainerPoint(ring[ring.length - 1]),
        map.latLngToContainerPoint(ring[0])
      ]);
    }
  });

  return segments;
}

function isNearLayerStroke(
  layer: L.Polyline | L.Polygon,
  map: L.Map,
  containerPoint: L.Point,
  thresholdPx = DRAWN_BORDER_HIT_PX
): boolean {
  const strokeWeight = Number(layer.options.weight ?? 3);
  const hitDistance = Math.max(thresholdPx, strokeWeight / 2 + 4);

  if (layer instanceof L.Polygon) {
    let minDistance = Infinity;
    for (const [start, end] of collectStrokeSegments(layer, map)) {
      minDistance = Math.min(minDistance, pointToSegmentDistance(containerPoint, start, end));
      if (minDistance <= hitDistance) {
        return true;
      }
    }
    return minDistance <= hitDistance;
  }

  const bounds = layer.getBounds();
  if (!bounds.isValid()) {
    return false;
  }
  const northWest = map.latLngToContainerPoint(bounds.getNorthWest());
  const northEast = map.latLngToContainerPoint(bounds.getNorthEast());
  const southEast = map.latLngToContainerPoint(bounds.getSouthEast());
  const southWest = map.latLngToContainerPoint(bounds.getSouthWest());
  const edges: Array<[L.Point, L.Point]> = [
    [northWest, northEast],
    [northEast, southEast],
    [southEast, southWest],
    [southWest, northWest]
  ];
  let minEdgeDistance = Infinity;
  for (const [start, end] of edges) {
    minEdgeDistance = Math.min(minEdgeDistance, pointToSegmentDistance(containerPoint, start, end));
    if (minEdgeDistance <= hitDistance) {
      return true;
    }
  }
  return minEdgeDistance <= hitDistance;
}

function getCircleRadiusPx(layer: L.Circle, map: L.Map): number {
  const center = map.latLngToContainerPoint(layer.getLatLng());
  const bounds = layer.getBounds();
  const east = map.latLngToContainerPoint(L.latLng(bounds.getCenter().lat, bounds.getEast()));
  return Math.max(Math.abs(east.x - center.x), 1);
}

function isNearCircleStroke(
  layer: L.Circle,
  map: L.Map,
  containerPoint: L.Point,
  thresholdPx = DRAWN_BORDER_HIT_PX
): boolean {
  const strokeWeight = Number(layer.options.weight ?? 3);
  const hitDistance = Math.max(thresholdPx, strokeWeight / 2 + 4);
  const center = map.latLngToContainerPoint(layer.getLatLng());
  const distance = Math.hypot(containerPoint.x - center.x, containerPoint.y - center.y);
  const radiusPx = getCircleRadiusPx(layer, map);
  return Math.abs(distance - radiusPx) <= hitDistance;
}

function enableCircleDrag(
  layer: L.Circle,
  map: L.Map,
  onDragEnd: () => void,
  drawToolActiveRef: { current: boolean }
) {
  type InteractionMode = "idle" | "move" | "scale";

  let mode: InteractionMode = "idle";
  let startLatLng: L.LatLng | undefined;
  let originalGeometry: LayerGeometryBackup | undefined;
  let scaleStartDistance: number | undefined;
  let borderHover = false;
  let scaleHoverPreview = false;

  const updateScaleHoverPreview = (nearBorder: boolean) => {
    if (mode !== "idle") {
      return;
    }
    if (nearBorder && !scaleHoverPreview) {
      scaleHoverPreview = true;
      applyDrawnLayerScaleStyle(layer);
      return;
    }
    if (!nearBorder && scaleHoverPreview) {
      scaleHoverPreview = false;
      applyHoverStyle(layer);
    }
  };

  const resetCursor = () => {
    if (mode === "idle") {
      setDrawnInteractionCursor(layer, map, null);
    }
  };

  const onMouseMove = (event: L.LeafletMouseEvent) => {
    if (mode === "move" && startLatLng && originalGeometry?.latlng) {
      setDrawnInteractionCursor(layer, map, "move");
      const delta = {
        lat: event.latlng.lat - startLatLng.lat,
        lng: event.latlng.lng - startLatLng.lng
      };
      layer.setLatLng(
        L.latLng(originalGeometry.latlng.lat + delta.lat, originalGeometry.latlng.lng + delta.lng)
      );
      return;
    }

    if (
      mode === "scale" &&
      scaleStartDistance &&
      originalGeometry?.latlng &&
      originalGeometry.radius !== undefined
    ) {
      setDrawnInteractionCursor(layer, map, "scale");
      const centerPoint = map.latLngToContainerPoint(originalGeometry.latlng);
      const currentDistance = Math.hypot(
        event.containerPoint.x - centerPoint.x,
        event.containerPoint.y - centerPoint.y
      );
      const scaleFactor = Math.max(DRAWN_SCALE_MIN, currentDistance / scaleStartDistance);
      layer.setLatLng(originalGeometry.latlng);
      layer.setRadius(originalGeometry.radius * scaleFactor);
    }
  };

  const onMouseUp = () => {
    if (mode === "idle") {
      return;
    }

    const wasScaling = mode === "scale";
    mode = "idle";
    startLatLng = undefined;
    originalGeometry = undefined;
    scaleStartDistance = undefined;
    map.dragging.enable();
    map.off("mousemove", onMouseMove);
    map.off("mouseup", onMouseUp);
    if (wasScaling) {
      restoreDrawnLayerAppearance(layer);
    }
    resetCursor();
    onDragEnd();
  };

  layer.on("mousemove", (event: L.LeafletMouseEvent) => {
    if (drawToolActiveRef.current || mode !== "idle") {
      return;
    }
    const nearBorder = isNearCircleStroke(layer, map, event.containerPoint);
    borderHover = nearBorder;
    updateScaleHoverPreview(nearBorder);
    setDrawnInteractionCursor(layer, map, nearBorder ? "scale" : "move");
  });

  layer.on("mouseout", () => {
    borderHover = false;
    scaleHoverPreview = false;
    resetCursor();
  });

  layer.on("mousedown", (event: L.LeafletMouseEvent) => {
    if (drawToolActiveRef.current) {
      return;
    }

    L.DomEvent.stop(event);
    const nearBorder = borderHover || isNearCircleStroke(layer, map, event.containerPoint);

    originalGeometry = backupLayerGeometry(layer);

    if (nearBorder) {
      const center = originalGeometry.latlng;
      if (!center || originalGeometry.radius === undefined) {
        return;
      }
      const centerPoint = map.latLngToContainerPoint(center);
      scaleStartDistance =
        Math.hypot(
          event.containerPoint.x - centerPoint.x,
          event.containerPoint.y - centerPoint.y
        ) || 1;
      mode = "scale";
      applyDrawnLayerScaleStyle(layer);
      setDrawnInteractionCursor(layer, map, "scale");
    } else {
      startLatLng = event.latlng;
      mode = "move";
      setDrawnInteractionCursor(layer, map, "move");
    }

    map.dragging.disable();
    map.on("mousemove", onMouseMove);
    map.on("mouseup", onMouseUp);
  });
}

function enablePathDrag(
  layer: L.Polyline | L.Polygon,
  map: L.Map,
  onDragEnd: () => void,
  drawToolActiveRef: { current: boolean }
) {
  type InteractionMode = "idle" | "move" | "scale";

  let mode: InteractionMode = "idle";
  let startLatLng: L.LatLng | undefined;
  let originalLatLngs: unknown;
  let scaleCenter: L.LatLng | undefined;
  let scaleStartDistance: number | undefined;
  let borderHover = false;
  let scaleHoverPreview = false;

  const updateScaleHoverPreview = (nearBorder: boolean) => {
    if (mode !== "idle") {
      return;
    }
    if (nearBorder && !scaleHoverPreview) {
      scaleHoverPreview = true;
      applyDrawnLayerScaleStyle(layer);
      return;
    }
    if (!nearBorder && scaleHoverPreview) {
      scaleHoverPreview = false;
      applyHoverStyle(layer);
      applyLineWeightForLayer(layer, map.getZoom());
    }
  };

  const resetCursor = () => {
    if (mode === "idle") {
      setDrawnInteractionCursor(layer, map, null);
    }
  };

  const onMouseMove = (event: L.LeafletMouseEvent) => {
    if (mode === "move" && startLatLng && originalLatLngs) {
      setDrawnInteractionCursor(layer, map, "move");
      const delta = {
        lat: event.latlng.lat - startLatLng.lat,
        lng: event.latlng.lng - startLatLng.lng
      };
      layer.setLatLngs(
        translateLatLngs(originalLatLngs, delta) as L.LatLng[] | L.LatLng[][] | L.LatLng[][][]
      );
      layer.redraw();
      return;
    }

    if (mode === "scale" && scaleCenter && scaleStartDistance && originalLatLngs) {
      setDrawnInteractionCursor(layer, map, "scale");
      const centerPoint = map.latLngToContainerPoint(scaleCenter);
      const currentDistance = Math.hypot(
        event.containerPoint.x - centerPoint.x,
        event.containerPoint.y - centerPoint.y
      );
      const scaleFactor = Math.max(DRAWN_SCALE_MIN, currentDistance / scaleStartDistance);
      layer.setLatLngs(
        scaleLatLngs(originalLatLngs, scaleCenter, scaleFactor, map) as
          | L.LatLng[]
          | L.LatLng[][]
          | L.LatLng[][][]
      );
      layer.redraw();
    }
  };

  const onMouseUp = () => {
    if (mode === "idle") {
      return;
    }

    const wasScaling = mode === "scale";
    mode = "idle";
    startLatLng = undefined;
    originalLatLngs = undefined;
    scaleCenter = undefined;
    scaleStartDistance = undefined;
    map.dragging.enable();
    map.off("mousemove", onMouseMove);
    map.off("mouseup", onMouseUp);
    if (wasScaling) {
      restoreDrawnLayerAppearance(layer);
    }
    resetCursor();
    onDragEnd();
  };

  layer.on("mousemove", (event: L.LeafletMouseEvent) => {
    if (drawToolActiveRef.current || mode !== "idle") {
      return;
    }
    const nearBorder = isNearLayerStroke(layer, map, event.containerPoint);
    borderHover = nearBorder;
    updateScaleHoverPreview(nearBorder);
    setDrawnInteractionCursor(layer, map, nearBorder ? "scale" : "move");
  });

  layer.on("mouseout", () => {
    borderHover = false;
    scaleHoverPreview = false;
    resetCursor();
  });

  layer.on("mousedown", (event: L.LeafletMouseEvent) => {
    if (drawToolActiveRef.current) {
      return;
    }

    L.DomEvent.stop(event);
    const nearBorder = borderHover || isNearLayerStroke(layer, map, event.containerPoint);

    if (nearBorder) {
      const center = getLayerLatLngCenter(layer);
      if (!center) {
        return;
      }
      scaleCenter = center;
      originalLatLngs = cloneLatLngs(layer.getLatLngs());
      const centerPoint = map.latLngToContainerPoint(center);
      scaleStartDistance =
        Math.hypot(
          event.containerPoint.x - centerPoint.x,
          event.containerPoint.y - centerPoint.y
        ) || 1;
      mode = "scale";
      applyDrawnLayerScaleStyle(layer);
      setDrawnInteractionCursor(layer, map, "scale");
    } else {
      startLatLng = event.latlng;
      originalLatLngs = cloneLatLngs(layer.getLatLngs());
      mode = "move";
      setDrawnInteractionCursor(layer, map, "move");
    }

    map.dragging.disable();
    map.on("mousemove", onMouseMove);
    map.on("mouseup", onMouseUp);
  });
}

function cloneLatLngs(latLngs: unknown): unknown {
  if (Array.isArray(latLngs)) {
    return latLngs.map(cloneLatLngs);
  }

  if (latLngs instanceof L.LatLng) {
    return L.latLng(latLngs.lat, latLngs.lng, latLngs.alt);
  }

  return latLngs;
}

function translateLatLngs(latLngs: unknown, delta: { lat: number; lng: number }): unknown {
  if (Array.isArray(latLngs)) {
    return latLngs.map((item) => translateLatLngs(item, delta));
  }

  if (latLngs instanceof L.LatLng) {
    return L.latLng(latLngs.lat + delta.lat, latLngs.lng + delta.lng, latLngs.alt);
  }

  return latLngs;
}

function attachHoverHandlers(
  layer: L.Layer,
  selectedLayersRef: { current: Map<L.Layer, Feature> },
  map: L.Map
) {
  layer.on("mouseover", () => {
    if (selectedLayersRef.current.has(layer)) {
      return;
    }
    applyLineWeightForLayer(layer, map.getZoom());
    applyHoverStyle(layer);
  });
  layer.on("mouseout", () => {
    if (selectedLayersRef.current.has(layer)) {
      return;
    }
    resetLayerHighlight(layer);
    applyLineWeightForLayer(layer, map.getZoom());
  });
}

const HOVER_OUTLINE_COLOR = "#f97316";
const HOVER_FILL_COLOR = "#fb923c";
const HIGHLIGHT_OUTLINE_COLOR = "#ec4899";
const HIGHLIGHT_FILL_COLOR = "#f472b6";

const AMM_LINE_PANES = new Set<string>([AMM_PANE_LINE, AMM_PANE_MARKING]);
const AMM_LINE_BASE_WEIGHT = new WeakMap<L.Layer, number>();

function getLineZoomMultiplier(zoom: number): number {
  if (zoom <= 14) return 1;
  if (zoom <= 15) return 1.25;
  if (zoom <= 16) return 1.6;
  if (zoom <= 17) return 2.1;
  return 2.6;
}

function applyLineWeightForZoom(
  map: L.Map,
  group: L.FeatureGroup,
  selectedLayers: Map<L.Layer, Feature>
) {
  const multiplier = getLineZoomMultiplier(map.getZoom());
  group.eachLayer((layer) => {
    if (selectedLayers.has(layer)) return;
    setLineWeight(layer, multiplier);
  });
}

function applyLineWeightForLayer(layer: L.Layer, zoom: number) {
  setLineWeight(layer, getLineZoomMultiplier(zoom));
}

function setLineWeight(layer: L.Layer, multiplier: number) {
  if (!isPath(layer) || isCircleMarker(layer)) return;
  const pane = (layer.options as L.PathOptions).pane;
  if (!pane || !AMM_LINE_PANES.has(pane)) return;
  let baseWeight = AMM_LINE_BASE_WEIGHT.get(layer);
  if (baseWeight === undefined) {
    baseWeight = (layer.options as L.PathOptions).weight ?? 1;
    AMM_LINE_BASE_WEIGHT.set(layer, baseWeight);
  }
  layer.setStyle({ weight: baseWeight * multiplier });
}

function applyHoverStyle(layer: L.Layer) {
  if (layer instanceof L.Marker) {
    return;
  }

  if (isCircleMarker(layer)) {
    const current = layer.options as L.CircleMarkerOptions;
    layer.setStyle({
      color: HOVER_OUTLINE_COLOR,
      fillColor: current.fillColor ?? HOVER_FILL_COLOR,
      fillOpacity: 0.7,
      radius: Math.max((current.radius ?? 3) + 1.5, 4),
      weight: Math.max((current.weight ?? 1) + 1, 1.5)
    });
    return;
  }

  if (isPath(layer)) {
    const current = layer.options as L.PathOptions;
    layer.setStyle({
      color: HOVER_OUTLINE_COLOR,
      weight: Math.max((current.weight ?? 1) + 1.5, 2),
      fillColor: current.fillColor,
      fillOpacity: typeof current.fillOpacity === "number"
        ? Math.min(current.fillOpacity + 0.12, 0.85)
        : current.fillOpacity
    });
  }
}

function applyHighlightStyle(layer: L.Layer) {
  if (layer instanceof L.Marker) {
    layer.setOpacity(1);
    return;
  }

  if (isCircleMarker(layer)) {
    layer.setStyle({
      color: HIGHLIGHT_OUTLINE_COLOR,
      fillColor: HIGHLIGHT_FILL_COLOR,
      fillOpacity: 1,
      radius: 8,
      weight: 4
    });
    layer.bringToFront();
    return;
  }

  if (isPath(layer)) {
    layer.setStyle({
      color: HIGHLIGHT_OUTLINE_COLOR,
      fillColor: HIGHLIGHT_FILL_COLOR,
      fillOpacity: 0.45,
      weight: 5
    });
    layer.bringToFront();
  }
}

function resetLayerHighlight(layer: L.Layer | null) {
  if (!layer) {
    return;
  }

  if (isCircleMarker(layer)) {
    const feature = (layer as L.Layer & { feature?: Feature }).feature;
    layer.setStyle(feature?.properties?.source === "user-drawn" ? drawnPathStyle() : ammPointStyle(feature as Feature));
    return;
  }

  if (isPath(layer)) {
    const feature = (layer as L.Layer & { feature?: Feature }).feature;
    const isDrawn = feature?.properties?.source === "user-drawn";
    layer.setStyle(
      isDrawn
        ? drawnPathStyle(getLayerMapZoom(layer))
        : ammFeatureStyle(feature as Feature)
    );
  }
}

function isPath(layer: L.Layer): layer is L.Path {
  return "setStyle" in layer;
}

function isPolylineLike(layer: L.Layer): layer is L.Polyline | L.Polygon {
  return "getLatLngs" in layer && "setLatLngs" in layer;
}

function isDrawnCircle(layer: L.Layer): layer is L.Circle {
  return layer instanceof L.Circle && "_mRadius" in layer;
}

function isCircleMarker(layer: L.Layer): layer is L.CircleMarker {
  return layer instanceof L.CircleMarker;
}
