import Database from "better-sqlite3-multiple-ciphers";
import type { AirportSummary } from "../types/domain.js";
import type { Feature, Geometry } from "../types/geojson.js";

type AirportRow = {
  Icao?: string;
  Id?: string;
  GEOJSON?: string;
  ZipPath?: string;
  ValidFrom?: string;
  ValidTill?: string;
};

export class AirportIndexService {
  constructor(private readonly sqlcipherKey?: string) {}

  listAirports(customersDbPath: string): AirportSummary[] {
    const db = new Database(customersDbPath, { readonly: true, fileMustExist: true });
    try {
      const rows = db.prepare("select * from Airports order by Icao").all() as AirportRow[];
      return rows.map((row) => {
        const code = row.Icao ?? row.Id ?? "UNKNOWN";
        return {
          code,
          name: code,
          outline: parseOutline(row)
        };
      });
    } finally {
      db.close();
    }
  }
}

function parseOutline(row: AirportRow): Feature | undefined {
  if (!row.GEOJSON) {
    return undefined;
  }

  try {
    const geometry = JSON.parse(row.GEOJSON) as Geometry;
    return {
      type: "Feature",
      geometry,
      properties: {
        airportCode: row.Icao,
        zipPath: row.ZipPath,
        validFrom: row.ValidFrom,
        validTill: row.ValidTill,
        layer: "airport-outline"
      }
    };
  } catch {
    return undefined;
  }
}
