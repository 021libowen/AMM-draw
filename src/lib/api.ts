import type { AirportSummary, FeatureCollection, ImportedPackage } from "./geojson";

const apiBase = (import.meta.env.VITE_API_BASE ?? "").replace(/\/$/, "");

async function request<T>(url: string, options?: RequestInit): Promise<T> {
  const response = await fetch(`${apiBase}${url}`, {
    headers: {
      "Content-Type": "application/json",
      ...options?.headers
    },
    ...options
  });

  if (!response.ok) {
    const body = (await response.json().catch(() => undefined)) as { error?: string } | undefined;
    throw new Error(body?.error ?? `请求失败: ${response.status}`);
  }

  return response.json() as Promise<T>;
}

export function listPackages() {
  return request<{ cycles: ImportedPackage[] }>("/api/packages");
}

export function listAirports(cycle: string) {
  return request<{ airports: AirportSummary[] }>(`/api/cycles/${cycle}/airports`);
}

export function getAirportMap(cycle: string, airportCode: string) {
  return request<FeatureCollection>(`/api/cycles/${cycle}/airports/${airportCode}/map`);
}
