import { z } from 'zod';
import type {
  ActivityRecord,
  AiProposal,
  AiProviderConfig,
  AthleteProfile,
  DailyFitnessMetric,
  OpenRunnerPlanV1,
  PersonalRecord,
  ShoeRecord,
} from '../types';

export const OPENRUNNER_BACKUP_FORMAT = 'openrunner-backup' as const;
export const OPENRUNNER_BACKUP_SCHEMA_VERSION = '1.0.0' as const;

export type SanitizedAiProviderConfig = Omit<AiProviderConfig, 'apiKey'>;

export interface StoredPlanBackupRecord {
  id: string;
  status: 'draft' | 'active' | 'completed' | 'archived';
  plan: OpenRunnerPlanV1;
  createdAt?: string;
  updatedAt?: string;
}

export interface OpenRunnerBackupData {
  profile?: AthleteProfile;
  plans: OpenRunnerPlanV1[];
  planRecords?: StoredPlanBackupRecord[];
  personalRecords: PersonalRecord[];
  activities: ActivityRecord[];
  shoes: ShoeRecord[];
  dailyFitnessMetrics?: DailyFitnessMetric[];
  /** Stored without API keys for safe offline export */
  aiProviders?: SanitizedAiProviderConfig[];
  proposals?: AiProposal[];
}

export interface OpenRunnerBackupBundle {
  format: typeof OPENRUNNER_BACKUP_FORMAT;
  schemaVersion: typeof OPENRUNNER_BACKUP_SCHEMA_VERSION;
  exportedAt: string;
  appVersion?: string;
  checksum: string;
  counts: {
    plans: number;
    activities: number;
    personalRecords: number;
    shoes: number;
  };
  data: OpenRunnerBackupData;
}

export interface CreateBackupOptions {
  exportedAt?: string;
  appVersion?: string;
  pretty?: boolean;
}

export interface ParseBackupOptions {
  /** Reject the backup if the integrity checksum does not match (default: false -> emits warning) */
  strictChecksum?: boolean;
  /** Reject the backup if required collections (`plans`, `activities`, `personalRecords`, `shoes`) are missing or not arrays */
  strictCollections?: boolean;
}

export type ParseBackupResult =
  | {
      ok: true;
      bundle: OpenRunnerBackupBundle;
      warnings: string[];
    }
  | {
      ok: false;
      errors: string[];
    };

/**
 * Deterministic 32-bit FNV-1a checksum in pure TypeScript (zero Node/crypto dependencies).
 */
function computeDataChecksum(data: OpenRunnerBackupData): string {
  const json = JSON.stringify(data);
  let hash = 0x811c9dc5;
  for (let i = 0; i < json.length; i++) {
    hash ^= json.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

function stripApiKeys(
  providers?: ReadonlyArray<AiProviderConfig | SanitizedAiProviderConfig>,
): SanitizedAiProviderConfig[] | undefined {
  if (!providers) {
    return undefined;
  }
  return providers.map((p) => {
    const { apiKey: _redacted, ...rest } = p as AiProviderConfig;
    return rest;
  });
}

/**
 * Serializes all openRunner local data into a schema-versioned, lossless JSON backup string.
 * Automatically redacts any `apiKey` fields from AI provider configurations.
 */
export function createOpenRunnerBackup(
  input: Partial<Omit<OpenRunnerBackupData, 'aiProviders'>> & {
    aiProviders?: ReadonlyArray<AiProviderConfig | SanitizedAiProviderConfig>;
  },
  options: CreateBackupOptions = {},
): string {
  const data: OpenRunnerBackupData = {
    profile: input.profile,
    plans: input.plans ? input.plans.slice() : [],
    planRecords: input.planRecords ? input.planRecords.slice() : undefined,
    personalRecords: input.personalRecords ? input.personalRecords.slice() : [],
    activities: input.activities ? input.activities.slice() : [],
    shoes: input.shoes ? input.shoes.slice() : [],
    dailyFitnessMetrics: input.dailyFitnessMetrics
      ? input.dailyFitnessMetrics.slice()
      : undefined,
    aiProviders: stripApiKeys(input.aiProviders),
    proposals: input.proposals ? input.proposals.slice() : undefined,
  };

  const bundle: OpenRunnerBackupBundle = {
    format: OPENRUNNER_BACKUP_FORMAT,
    schemaVersion: OPENRUNNER_BACKUP_SCHEMA_VERSION,
    exportedAt: options.exportedAt ?? new Date().toISOString(),
    appVersion: options.appVersion,
    checksum: computeDataChecksum(data),
    counts: {
      plans: data.plans.length + (data.planRecords?.length ?? 0),
      activities: data.activities.length,
      personalRecords: data.personalRecords.length,
      shoes: data.shoes.length,
    },
    data,
  };

  const pretty = options.pretty ?? true;
  return JSON.stringify(bundle, null, pretty ? 2 : undefined);
}

const BackupEnvelopeSchema = z.object({
  format: z.literal(OPENRUNNER_BACKUP_FORMAT),
  schemaVersion: z.string().regex(/^\d+\.\d+\.\d+$/, 'Invalid semver schemaVersion'),
  exportedAt: z.string().min(1),
  appVersion: z.string().optional(),
  checksum: z.string().optional(),
  counts: z
    .object({
      plans: z.number().int().nonnegative(),
      activities: z.number().int().nonnegative(),
      personalRecords: z.number().int().nonnegative(),
      shoes: z.number().int().nonnegative(),
    })
    .optional(),
  data: z.object({
    profile: z
      .object({
        id: z.string(),
        displayName: z.string(),
        unitSystem: z.enum(['metric', 'imperial']),
        locale: z.enum(['en', 'zh-CN']),
        fitnessVdot: z.number(),
        thresholdPaceSecPerKm: z.number().optional(),
        maxHr: z.number().optional(),
        restingHr: z.number().optional(),
        allowOsAiDirectWrite: z.boolean(),
        updatedAt: z.string(),
      })
      .optional(),
    plans: z.array(z.unknown()).optional(),
    planRecords: z.array(z.unknown()).optional(),
    personalRecords: z.array(z.unknown()).optional(),
    activities: z.array(z.unknown()).optional(),
    shoes: z.array(z.unknown()).optional(),
    dailyFitnessMetrics: z.array(z.unknown()).optional(),
    aiProviders: z.array(z.unknown()).optional(),
    proposals: z.array(z.unknown()).optional(),
  }),
});

/**
 * Parses and validates an openRunner JSON backup file for lossless restore.
 * Enforces format & major schema version compatibility, redacts any accidentally present
 * API keys, and checks integrity checksums.
 */
export function parseOpenRunnerBackup(
  rawJson: string,
  options: ParseBackupOptions = {},
): ParseBackupResult {
  const cleaned = rawJson.replace(/^\uFEFF/, '').trim();
  if (cleaned.length === 0) {
    return { ok: false, errors: ['Backup JSON is empty'] };
  }

  let parsedRaw: unknown;
  try {
    parsedRaw = JSON.parse(cleaned);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, errors: [`Invalid JSON syntax: ${msg}`] };
  }

  const envelope = BackupEnvelopeSchema.safeParse(parsedRaw);
  if (!envelope.success) {
    const errors = envelope.error.issues.map((issue) => {
      const path = issue.path.length > 0 ? issue.path.join('.') : '<root>';
      return `${path}: ${issue.message}`;
    });
    return { ok: false, errors };
  }

  const value = envelope.data;
  const [major] = value.schemaVersion.split('.');
  if (major !== '1') {
    return {
      ok: false,
      errors: [
        `Unsupported backup schemaVersion "${value.schemaVersion}" (expected 1.x.x)`,
      ],
    };
  }

  const warnings: string[] = [];

  if (value.schemaVersion !== OPENRUNNER_BACKUP_SCHEMA_VERSION) {
    warnings.push(
      `Backup schemaVersion ${value.schemaVersion} differs from current ${OPENRUNNER_BACKUP_SCHEMA_VERSION}; restoring with v1 compatibility`,
    );
  }

  const rawData = value.data;
  const missingCollections: string[] = [];
  if (!Array.isArray(rawData.plans)) {
    missingCollections.push('data.plans');
  }
  if (!Array.isArray(rawData.activities)) {
    missingCollections.push('data.activities');
  }
  if (!Array.isArray(rawData.personalRecords)) {
    missingCollections.push('data.personalRecords');
  }
  if (!Array.isArray(rawData.shoes)) {
    missingCollections.push('data.shoes');
  }
  if (missingCollections.length > 0) {
    if (options.strictCollections) {
      return {
        ok: false,
        errors: missingCollections.map(
          (name) => `Required backup collection ${name} is missing or not an array`,
        ),
      };
    }
    for (const name of missingCollections) {
      warnings.push(`Backup ${name} missing; defaulted to empty array`);
    }
  }

  const normalizedData: OpenRunnerBackupData = {
    profile: rawData.profile,
    plans: (rawData.plans ?? []) as OpenRunnerPlanV1[],
    planRecords: rawData.planRecords as StoredPlanBackupRecord[] | undefined,
    personalRecords: (rawData.personalRecords ?? []) as PersonalRecord[],
    activities: (rawData.activities ?? []) as ActivityRecord[],
    shoes: (rawData.shoes ?? []) as ShoeRecord[],
    dailyFitnessMetrics: rawData.dailyFitnessMetrics as DailyFitnessMetric[] | undefined,
    aiProviders: stripApiKeys(
      rawData.aiProviders as ReadonlyArray<AiProviderConfig> | undefined,
    ),
    proposals: rawData.proposals as AiProposal[] | undefined,
  };

  const computedChecksum = computeDataChecksum(normalizedData);
  if (value.checksum && value.checksum !== computedChecksum) {
    const mismatchMsg = `Backup integrity checksum mismatch (expected ${value.checksum}, computed ${computedChecksum})`;
    if (options.strictChecksum) {
      return { ok: false, errors: [mismatchMsg] };
    }
    warnings.push(mismatchMsg);
  }

  const bundle: OpenRunnerBackupBundle = {
    format: OPENRUNNER_BACKUP_FORMAT,
    schemaVersion: OPENRUNNER_BACKUP_SCHEMA_VERSION,
    exportedAt: value.exportedAt,
    appVersion: value.appVersion,
    checksum: computedChecksum,
    counts: {
      plans: normalizedData.plans.length + (normalizedData.planRecords?.length ?? 0),
      activities: normalizedData.activities.length,
      personalRecords: normalizedData.personalRecords.length,
      shoes: normalizedData.shoes.length,
    },
    data: normalizedData,
  };

  return { ok: true, bundle, warnings };
}
