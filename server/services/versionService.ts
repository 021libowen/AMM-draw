import oracledb from "oracledb";
import path from "node:path";

// 尝试启用 Thick 模式（兼容旧版 Oracle），若 Instant Client 不存在则保持 Thin 模式
try {
  const rawDir = process.env.ORA_CLIENT_DIR;
  const libDir = rawDir ? path.resolve(rawDir) : undefined;
  oracledb.initOracleClient(libDir ? { libDir } : undefined);
  console.log("Oracle: Thick 模式已启用" + (libDir ? `（${libDir}）` : ""));
} catch {
  console.log("Oracle: Instant Client 未找到，使用 Thin 模式（需要 Oracle 12.1+）");
}

oracledb.outFormat = oracledb.OUT_FORMAT_OBJECT;

export interface VersionEntry {
  cycle: string;
  valValid: number;
  customersDbPath: string;
}

type OtherVersionRow = {
  DATAVERSION: string;
  VAL_VALID: number;
  DBPATH: string;
};

export interface OracleConfig {
  user: string;
  password: string;
  connectString: string;
}

export class VersionService {
  constructor(
    private readonly base: string,
    private readonly dbConfig: OracleConfig
  ) {}

  async listVersions(): Promise<VersionEntry[]> {
    const conn = await oracledb.getConnection(this.dbConfig);
    try {
      const result = await conn.execute<OtherVersionRow>(
        `SELECT DATAVERSION, VAL_VALID, DBPATH FROM (
           SELECT DATAVERSION, VAL_VALID, DBPATH FROM OTHER_VERSION
           WHERE DATA_TYPE = 'AmmData'
           ORDER BY VAL_VALID DESC, DATAVERSION DESC
         ) WHERE ROWNUM <= 6`
      );
      return (result.rows ?? []).map((row) => this.toVersionEntry(row));
    } finally {
      await conn.close();
    }
  }

  async getVersion(cycle: string): Promise<VersionEntry | undefined> {
    const conn = await oracledb.getConnection(this.dbConfig);
    try {
      const result = await conn.execute<OtherVersionRow>(
        `SELECT DATAVERSION, VAL_VALID, DBPATH FROM OTHER_VERSION
         WHERE DATA_TYPE = 'AmmData' AND DATAVERSION = :cycle`,
        { cycle }
      );
      const row = result.rows?.[0];
      return row ? this.toVersionEntry(row) : undefined;
    } finally {
      await conn.close();
    }
  }

  private toVersionEntry(row: OtherVersionRow): VersionEntry {
    return {
      cycle: row.DATAVERSION,
      valValid: row.VAL_VALID,
      customersDbPath: path.join(this.base, row.DBPATH)
    };
  }
}
