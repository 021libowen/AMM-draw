import type { Feature, FeatureCollection } from "./geojson.js";

export interface VersionEntry {
  cycle: string;
}

export interface AirportSummary {
  code: string;
  name: string;
  outline?: Feature;
}

export interface AirportMapResponse extends FeatureCollection {
  features: Feature[];
}
