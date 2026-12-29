import type * as SQLite from 'expo-sqlite';

export type NativeSqliteDb = SQLite.SQLiteDatabase;

export async function openOpenRunnerNativeDb(): Promise<NativeSqliteDb> {
  throw new Error('Native SQLite is not used on Web; repository uses localStorage store.');
}
