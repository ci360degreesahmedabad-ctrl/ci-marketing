import "dotenv/config";
import mysql from "mysql2/promise";
import { randomUUID, randomBytes, createHash } from "node:crypto";
export const id = randomUUID,
  secret = () => randomBytes(32).toString("hex"),
  hash = (s: string) => createHash("sha256").update(s).digest("hex");
export const demo =
  process.env.DEMO === "true" || process.env.NODE_ENV === "test";
if (demo && process.env.NODE_ENV === "production")
  throw Error("Production cannot run in demo mode");
if (!process.env.DATABASE_URL) throw Error("Set DATABASE_URL");
export const pool = mysql.createPool({
  uri: process.env.DATABASE_URL,
  timezone: "Z",
  dateStrings: ["DATE"],
  connectionLimit: 12,
  multipleStatements: false,
});
pool.on("connection", (c) => c.query("SET time_zone = '+00:00'"));
export class Problem extends Error {
  constructor(
    public status: number,
    msg: string,
  ) {
    super(msg);
  }
}
export function check(
  value: unknown,
  msg = "Not found",
  status = 404,
): asserts value {
  if (!value) throw new Problem(status, msg);
}
export type Row = Record<string, any>;
export type DB = mysql.Pool | mysql.PoolConnection;
export async function rows(
  sql: string,
  args: unknown[] = [],
  db: DB = pool,
): Promise<Row[]> {
  const [result] = await db.execute(sql, args as any[]);
  return result as Row[];
}
export async function one(sql: string, args: unknown[] = [], db: DB = pool) {
  return (await rows(sql, args, db))[0];
}
export async function run(sql: string, args: unknown[] = [], db: DB = pool) {
  return (await db.execute<mysql.ResultSetHeader>(sql, args as any[]))[0]
    .affectedRows;
}
export async function tx<T>(fn: (db: mysql.PoolConnection) => Promise<T>) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const c = await pool.getConnection();
    try {
      await c.beginTransaction();
      const result = await fn(c);
      await c.commit();
      return result;
    } catch (e) {
      await c.rollback().catch(() => {});
      const err = e as { code?: string; errno?: number };
      if (
        (err.code === "ER_LOCK_DEADLOCK" || err.errno === 1213) &&
        attempt < 2
      ) {
        await new Promise((r) => setTimeout(r, 25 * (attempt + 1)));
        continue;
      }
      throw e;
    } finally {
      c.release();
    }
  }
  throw Error("Transaction failed");
}
export function scope(w: string, db: DB = pool) {
  const list = (sql: string, args: unknown[] = []) =>
    rows(sql, [w, ...args], db);
  const first = (sql: string, args: unknown[] = []) =>
    one(sql, [w, ...args], db);
  const exec = (sql: string, args: unknown[] = []) =>
    run(sql, [w, ...args], db);
  const get = async (table: string, key: string, lock = false) => {
    const row = await first(
      "SELECT * FROM " +
        table +
        " WHERE w=? AND id=?" +
        (lock ? " FOR UPDATE" : ""),
      [key],
    );
    check(row);
    return row;
  };
  const add = async (table: string, values: Row) => {
    const key = id();
    await db.query("INSERT INTO " + table + " SET ?", {
      ...values,
      w,
      id: key,
    });
    return key;
  };
  const update = async (
    table: string,
    key: string,
    values: Row,
    version?: number,
  ) => {
    const [r] = await db.query<mysql.ResultSetHeader>(
      "UPDATE " +
        table +
        " SET ?, version=version+1 WHERE w=? AND id=?" +
        (version ? " AND version=?" : ""),
      [values, w, key, ...(version ? [version] : [])],
    );
    check(r.affectedRows, "Record changed. Refresh and try again.", 409);
  };
  const audit = (
    action: string,
    target: string | null,
    memberId: string | null = null,
  ) => add("audit", { action, target, memberId });
  return { w, db, list, first, exec, get, add, update, audit };
}
export type Scope = ReturnType<typeof scope>;
export const normalize = (s: string) =>
  s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
export const dealSql =
  "SELECT c.*,r.name owner,o.amount,o.currency,t.title,t.due FROM companies c LEFT JOIN reps r ON r.w=c.w AND c.repId=r.id JOIN opportunities o ON c.w=o.w AND o.companyId=c.id JOIN tasks t ON c.w=t.w AND t.companyId=c.id WHERE c.w=?";
