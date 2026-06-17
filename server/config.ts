import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

dotenv.config({ path: path.join(rootDir, ".env") });

export const config = {
  rootDir,
  dataBase: process.env.AMM_DATA_BASE ?? "",
  sqlcipherKey: process.env.AMM_SQLCIPHER_KEY,
  port: Number(process.env.PORT ?? 3001),
  oracle: {
    user: process.env.ORA_USER ?? "",
    password: process.env.ORA_PASSWORD ?? "",
    connectString: process.env.ORA_CONNECT_STRING ?? ""
  }
};
