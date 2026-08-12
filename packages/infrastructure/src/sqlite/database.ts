import { DatabaseSync } from "node:sqlite";

export type SqliteBindValue = bigint | Buffer | null | number | string;

export interface SqliteRunResult {
  readonly changes: bigint | number;
  readonly lastInsertRowid: bigint | number;
}

export interface SqliteDatabase {
  close(): void;
  isOpen(): boolean;
  exec(sql: string): void;
  get<T>(sql: string, parameters?: readonly SqliteBindValue[]): T | undefined;
  all<T>(sql: string, parameters?: readonly SqliteBindValue[]): T[];
  run(sql: string, parameters?: readonly SqliteBindValue[]): SqliteRunResult;
  pragmaRows<T = Readonly<Record<string, unknown>>>(pragma: string): T[];
  pragmaValue<T>(pragma: string): T;
}

class NodeSqliteDatabase implements SqliteDatabase {
  private readonly database: DatabaseSync;

  public constructor(database: DatabaseSync) {
    this.database = database;
  }

  public close(): void {
    this.database.close();
  }

  public isOpen(): boolean {
    return this.database.isOpen;
  }

  public exec(sql: string): void {
    this.database.exec(sql);
  }

  public get<T>(
    sql: string,
    parameters: readonly SqliteBindValue[] = [],
  ): T | undefined {
    return this.database.prepare(sql).get(...parameters) as T | undefined;
  }

  public all<T>(sql: string, parameters: readonly SqliteBindValue[] = []): T[] {
    return this.database.prepare(sql).all(...parameters) as T[];
  }

  public run(
    sql: string,
    parameters: readonly SqliteBindValue[] = [],
  ): SqliteRunResult {
    return this.database.prepare(sql).run(...parameters);
  }

  public pragmaRows<T = Readonly<Record<string, unknown>>>(
    pragma: string,
  ): T[] {
    return this.database.prepare(`PRAGMA ${pragma}`).all() as T[];
  }

  public pragmaValue<T>(pragma: string): T {
    const row = this.database.prepare(`PRAGMA ${pragma}`).get();
    if (row === undefined) {
      throw new Error(`PRAGMA ${pragma} returned no value`);
    }
    const values = Object.values(row);
    if (values.length !== 1) {
      throw new Error(
        `PRAGMA ${pragma} returned ${String(values.length)} values`,
      );
    }
    return values[0] as T;
  }
}

export function openSqliteDatabase(path: string): SqliteDatabase {
  const database = new DatabaseSync(path);
  database.exec("PRAGMA foreign_keys = ON");
  database.exec("PRAGMA busy_timeout = 5000");
  if (path !== ":memory:") {
    database.exec("PRAGMA journal_mode = WAL");
  }
  return new NodeSqliteDatabase(database);
}
