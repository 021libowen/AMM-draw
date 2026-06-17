import Database from "better-sqlite3-multiple-ciphers";
import path from "node:path";
import { openSqlcipherDatabase } from "./sqlcipher.js";
import { parseSpatialiteGeometry } from "./spatialiteGeometry.js";
import type { Feature, FeatureCollection, Geometry } from "../types/geojson.js";

type Row = Record<string, unknown>;

type AirportRow = {
  Icao?: string;
  ZipPath?: string;
};

const geometryColumnNames = ["geojson", "GeoJSON", "Geometry", "geometry", "geom", "shape", "wkt"];

export class AirportDataService {
  constructor(private readonly sqlcipherKey?: string) {}

  getAirportMap(customersDbPath: string, base: string, airportCode: string): FeatureCollection {
    const airportDbPath = this.resolveAirportDbPath(customersDbPath, base, airportCode);
    if (!airportDbPath) {
      return { type: "FeatureCollection", features: [] };
    }

    const db = openSqlcipherDatabase(airportDbPath, this.sqlcipherKey);
    try {
      const tables = db.prepare("select f_table_name, f_geometry_column from geometry_columns").all() as Array<{
        f_table_name: string;
        f_geometry_column: string;
      }>;

      const features = tables.flatMap((table) =>
        this.readGeoJsonFeatures(db, table.f_table_name, table.f_geometry_column)
      );
      return { type: "FeatureCollection", features };
    } finally {
      db.close();
    }
  }

  private resolveAirportDbPath(customersDbPath: string, base: string, airportCode: string): string | undefined {
    const customersDb = new Database(customersDbPath, { readonly: true, fileMustExist: true });
    try {
      const row = customersDb
        .prepare("select ZipPath from Airports where Icao = ? limit 1")
        .get(airportCode.toUpperCase()) as AirportRow | undefined;

      if (!row?.ZipPath) return undefined;
      return path.join(base, row.ZipPath);
    } finally {
      customersDb.close();
    }
  }

  private readGeoJsonFeatures(
    db: ReturnType<typeof openSqlcipherDatabase>,
    tableName: string,
    geometryColumnName?: string
  ) {
    const columns = db.prepare(`pragma table_info(${quoteIdentifier(tableName)})`).all() as Array<{
      name: string;
    }>;
    const geometryColumn =
      columns.find((column) => column.name.toLowerCase() === geometryColumnName?.toLowerCase()) ??
      columns.find((column) => geometryColumnNames.includes(column.name));
    if (!geometryColumn) {
      return [];
    }

    const rows = db
      .prepare(`select * from ${quoteIdentifier(tableName)} where ${quoteIdentifier(geometryColumn.name)} is not null`)
      .all() as Row[];

    return rows.flatMap((row) =>
      this.rowToFeatures(tableName, geometryColumn.name, row).map((feature) => ({
        ...feature,
        properties: {
          ...feature.properties,
          layer: tableName,
          sourceTable: tableName
        }
      }))
    );
  }

  private rowToFeatures(tableName: string, geometryColumn: string, row: Row): Feature[] {
    const geometryValue = row[geometryColumn];
    const spatialiteGeometry = parseSpatialiteGeometry(geometryValue);
    if (spatialiteGeometry) {
      return [
        {
          type: "Feature",
          geometry: spatialiteGeometry,
          properties: this.propertiesFromRow(tableName, row, geometryColumn)
        }
      ];
    }

    if (typeof geometryValue !== "string") {
      return [];
    }
    try {
      const parsed = JSON.parse(geometryValue) as Feature | FeatureCollection | Geometry;
      if (parsed.type === "FeatureCollection") {
        return parsed.features;
      }

      if (parsed.type === "Feature") {
        return [parsed];
      }

      return [
        {
          type: "Feature",
          geometry: parsed,
          properties: this.propertiesFromRow(tableName, row, geometryColumn)
        }
      ];
    } catch {
      return [];
    }
  }

  private propertiesFromRow(tableName: string, row: Row, geometryColumn: string) {
    return Object.fromEntries(
      Object.entries(row).filter(([key]) => key !== geometryColumn && key !== tableName)
    );
  }
}

function quoteIdentifier(identifier: string) {
  return `"${identifier.replace(/"/g, "\"\"")}"`;
}
