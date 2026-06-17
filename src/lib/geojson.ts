export type Position = [number, number] | [number, number, number];

export type Geometry =
  | { type: "Point"; coordinates: Position }
  | { type: "LineString"; coordinates: Position[] }
  | { type: "Polygon"; coordinates: Position[][] }
  | { type: "MultiPoint"; coordinates: Position[] }
  | { type: "MultiLineString"; coordinates: Position[][] }
  | { type: "MultiPolygon"; coordinates: Position[][][] };

export interface Feature {
  type: "Feature";
  geometry: Geometry;
  properties: Record<string, unknown>;
}

export interface FeatureCollection {
  type: "FeatureCollection";
  features: Feature[];
}

export interface ImportedPackage {
  cycle: string;
  valValid: number;
}

export interface AirportSummary {
  code: string;
  name: string;
  outline?: Feature;
}

const EARTH_RADIUS_M = 6378137;

function destinationPoint(
  lat: number,
  lng: number,
  distanceMeters: number,
  bearingRadians: number
): Position {
  const latRad = (lat * Math.PI) / 180;
  const lngRad = (lng * Math.PI) / 180;
  const angularDistance = distanceMeters / EARTH_RADIUS_M;

  const lat2 = Math.asin(
    Math.sin(latRad) * Math.cos(angularDistance) +
      Math.cos(latRad) * Math.sin(angularDistance) * Math.cos(bearingRadians)
  );
  const lng2 =
    lngRad +
    Math.atan2(
      Math.sin(bearingRadians) * Math.sin(angularDistance) * Math.cos(latRad),
      Math.cos(angularDistance) - Math.sin(latRad) * Math.sin(lat2)
    );

  return [(lng2 * 180) / Math.PI, (lat2 * 180) / Math.PI];
}

export function circleToPolygonGeometry(
  centerLat: number,
  centerLng: number,
  radiusMeters: number,
  segments = 64
): Extract<Geometry, { type: "Polygon" }> {
  const ring: Position[] = [];
  for (let index = 0; index <= segments; index += 1) {
    const bearing = (index / segments) * Math.PI * 2;
    ring.push(destinationPoint(centerLat, centerLng, radiusMeters, bearing));
  }
  return {
    type: "Polygon",
    coordinates: [ring]
  };
}

export function readCircleRadiusMeters(properties: Record<string, unknown> | null | undefined): number | null {
  if (!properties) {
    return null;
  }

  const radius = properties.radius;
  if (typeof radius === "number" && radius > 0) {
    return radius;
  }
  if (typeof radius === "string") {
    const parsed = Number(radius);
    if (Number.isFinite(parsed) && parsed > 0) {
      return parsed;
    }
  }

  return null;
}

export function isDrawnCircleFeature(feature: Feature): boolean {
  if (feature.geometry.type !== "Point") {
    return false;
  }
  if (feature.properties?.shape === "circle") {
    return readCircleRadiusMeters(feature.properties) !== null;
  }
  return readCircleRadiusMeters(feature.properties) !== null;
}

export function normalizeGeometryForExport(feature: Feature): Geometry {
  if (feature.geometry.type === "Polygon" || feature.geometry.type === "MultiPolygon") {
    return feature.geometry;
  }

  if (feature.geometry.type !== "Point") {
    return feature.geometry;
  }

  const radius = readCircleRadiusMeters(feature.properties);
  if (radius === null) {
    return feature.geometry;
  }

  const [lng, lat] = feature.geometry.coordinates;
  return circleToPolygonGeometry(lat, lng, radius);
}
