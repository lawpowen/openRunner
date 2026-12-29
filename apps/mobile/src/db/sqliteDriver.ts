import * as SQLite from 'expo-sqlite';
import { DB_NAME, PRAGMA_WAL_SQL, SCHEMA_SQL } from './schemaSql';

export type NativeSqliteDb = SQLite.SQLiteDatabase;

let nativeDbPromise: Promise<NativeSqliteDb> | null = null;

export async function openOpenRunnerNativeDb(): Promise<NativeSqliteDb> {
  if (!nativeDbPromise) {
    nativeDbPromise = (async () => {
      const db = await SQLite.openDatabaseAsync(DB_NAME);
      await db.execAsync(PRAGMA_WAL_SQL);
      await db.execAsync(SCHEMA_SQL);
      return db;
    })();
  }
  return nativeDbPromise;
}
