import express from "express";
import cors from "cors";
import path from "node:path";
import { config } from "./config.js";
import { VersionService } from "./services/versionService.js";
import { AirportIndexService } from "./services/airportIndexService.js";
import { AirportDataService } from "./services/airportDataService.js";

const app = express();
const isProduction = process.env.NODE_ENV === "production";

const versionService = new VersionService(config.dataBase, config.oracle);
const airportIndexService = new AirportIndexService(config.sqlcipherKey);
const airportDataService = new AirportDataService(config.sqlcipherKey);

app.use(cors());
app.use(express.json({ limit: "10mb" }));

app.get("/api/health", (_req, res) => {
  res.json({ ok: true });
});

app.get("/api/packages", async (_req, res, next) => {
  try {
    const versions = await versionService.listVersions();
    res.json({ cycles: versions.map((v) => ({ cycle: v.cycle, valValid: v.valValid })) });
  } catch (error) {
    next(error);
  }
});

app.get("/api/cycles/:cycle/airports", async (req, res, next) => {
  try {
    const version = await versionService.getVersion(req.params.cycle);
    if (!version) {
      res.status(404).json({ error: "未找到指定期数" });
      return;
    }

    const airports = airportIndexService.listAirports(version.customersDbPath);
    res.json({ airports });
  } catch (error) {
    next(error);
  }
});

app.get("/api/cycles/:cycle/airports/:airportCode/map", async (req, res, next) => {
  try {
    const version = await versionService.getVersion(req.params.cycle);
    if (!version) {
      res.status(404).json({ error: "未找到指定期数" });
      return;
    }

    const map = airportDataService.getAirportMap(
      version.customersDbPath,
      config.dataBase,
      req.params.airportCode
    );
    res.json(map);
  } catch (error) {
    next(error);
  }
});

if (isProduction) {
  const distDir = path.join(config.rootDir, "dist");
  app.use(express.static(distDir));
  app.get(/^(?!\/api).*/, (_req, res) => {
    res.sendFile(path.join(distDir, "index.html"));
  });
}

app.use((error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  const message = error instanceof Error ? error.message : "未知错误";
  res.status(500).json({ error: message });
});

app.listen(config.port, () => {
  console.log(`AMM ${isProduction ? "应用" : "API"} listening on http://localhost:${config.port}`);
});
