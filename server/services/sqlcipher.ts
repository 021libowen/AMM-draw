import Database from "better-sqlite3-multiple-ciphers";

export function openSqlcipherDatabase(dbPath: string, key?: string) {
  if (!key) {
    throw new Error("未配置 AMM_SQLCIPHER_KEY，无法读取 SQLCipher 加密数据库");
  }

  const db = new Database(dbPath, { readonly: true, fileMustExist: true });
  db.pragma("cipher = 'sqlcipher'");
  db.pragma("legacy = 3");
  db.pragma(`key = '${escapePragmaValue(key)}'`);
  return db;
}

function escapePragmaValue(value: string) {
  return value.replace(/'/g, "''");
}
