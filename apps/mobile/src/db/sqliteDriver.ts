import * as SQLite from 'expo-sqlite';
import { DB_NAME, PRAGMA_WAL_SQL, SCHEMA_SQL } from './schemaSql';

export type NativeSqliteDb = SQLite.SQLiteDatabase;

let nativeDbPromise: Promise<NativeSqliteDb> | null = null;

const ATHLETE_PROFILE_MIGRATION_COLUMNS: Array<{ name: string; sqlType: string }> = [
  { name: 'gender', sqlType: 'TEXT' },
  { name: 'birth_year', sqlType: 'INTEGER' },
  { name: 'height_cm', sqlType: 'REAL' },
  { name: 'weight_kg', sqlType: 'REAL' },
  { name: 'bio', sqlType: 'TEXT' },
  { name: 'coach_memory_json', sqlType: 'TEXT' },
];

async function migrateAthleteProfileColumns(db: NativeSqliteDb): Promise<void> {
  const columns = await db.getAllAsync<{ name: string }>('PRAGMA table_info(athlete_profiles)');
  const existing = new Set(columns.map((c) => c.name));
  for (const col of ATHLETE_PROFILE_MIGRATION_COLUMNS) {
    if (!existing.has(col.name)) {
      await db.execAsync(`ALTER TABLE athlete_profiles ADD COLUMN ${col.name} ${col.sqlType};`);
    }
  }
}

export async function openOpenRunnerNativeDb(): Promise<NativeSqliteDb> {
  if (!nativeDbPromise) {
    const run = (async () => {
      const db = await SQLite.openDatabaseAsync(DB_NAME);
      await db.execAsync(PRAGMA_WAL_SQL);
      await db.execAsync(SCHEMA_SQL);
      await migrateAthleteProfileColumns(db);
      return db;
    })();
    nativeDbPromise = run;
    run.catch(() => {
      if (nativeDbPromise === run) {
        nativeDbPromise = null;
      }
    });
  }
  return nativeDbPromise;
}
