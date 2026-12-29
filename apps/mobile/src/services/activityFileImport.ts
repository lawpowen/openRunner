import { Platform } from 'react-native';
import type * as DocumentPicker from 'expo-document-picker';
import { File as ExpoFile } from 'expo-file-system';
import {
  parseFitActivity,
  parseGpxActivity,
  parseTcxActivity,
  type ActivityRecord,
  type HrMergeSource,
} from '@openrunner/core';

export async function readPickedAssetBytes(
  asset: DocumentPicker.DocumentPickerAsset,
): Promise<Uint8Array> {
  if (Platform.OS === 'web') {
    if (asset.file) {
      const buf = await asset.file.arrayBuffer();
      return new Uint8Array(buf);
    }
    const res = await fetch(asset.uri);
    const buf = await res.arrayBuffer();
    return new Uint8Array(buf);
  }
  const file = new ExpoFile(asset.uri);
  const bytes = await file.bytes();
  return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

export async function readPickedAssetText(
  asset: DocumentPicker.DocumentPickerAsset,
): Promise<string> {
  if (Platform.OS === 'web') {
    if (asset.file) {
      return asset.file.text();
    }
    const res = await fetch(asset.uri);
    return res.text();
  }
  const file = new ExpoFile(asset.uri);
  return file.text();
}

export interface ParsedPickedActivity {
  activity: ActivityRecord;
  format: 'fit' | 'tcx' | 'gpx';
  hrMergeSource: HrMergeSource;
  fileName: string;
}

/**
 * Parses a single DocumentPicker asset (.gpx / .tcx / .fit) with binary/XML content-sniffing
 * fallback for cloud document providers (such as Google Drive) that strip file extensions.
 */
export async function parsePickedActivityAsset(
  asset: DocumentPicker.DocumentPickerAsset,
  options?: {
    fallbackTitle?: string;
    isZh?: boolean;
    ignoreFitCrc?: boolean;
  },
): Promise<ParsedPickedActivity> {
  const isZh = options?.isZh ?? false;
  const ignoreFitCrc = options?.ignoreFitCrc ?? true;
  const fileName = asset.name || 'activity';
  const lowerName = fileName.toLowerCase();
  const baseTitle =
    fileName.replace(/\.(fit|tcx|gpx)$/i, '').trim() || options?.fallbackTitle || undefined;

  if (lowerName.endsWith('.fit')) {
    const bytes = await readPickedAssetBytes(asset);
    return {
      activity: parseFitActivity(bytes, { title: baseTitle, ignoreCrc: ignoreFitCrc }),
      format: 'fit',
      hrMergeSource: 'fit_merge',
      fileName,
    };
  }

  if (lowerName.endsWith('.tcx')) {
    const xml = await readPickedAssetText(asset);
    return {
      activity: parseTcxActivity(xml, { title: baseTitle }),
      format: 'tcx',
      hrMergeSource: 'tcx_merge',
      fileName,
    };
  }

  if (lowerName.endsWith('.gpx')) {
    const xml = await readPickedAssetText(asset);
    return {
      activity: parseGpxActivity(xml),
      format: 'gpx',
      hrMergeSource: 'gpx_merge',
      fileName,
    };
  }

  // Content-based sniffing fallback (cloud pickers that omit file extension)
  const bytes = await readPickedAssetBytes(asset);
  const isFitMagic =
    bytes.byteLength >= 12 &&
    bytes[8] === 0x2e &&
    bytes[9] === 0x46 &&
    bytes[10] === 0x49 &&
    bytes[11] === 0x54;
  if (isFitMagic) {
    return {
      activity: parseFitActivity(bytes, { title: baseTitle, ignoreCrc: ignoreFitCrc }),
      format: 'fit',
      hrMergeSource: 'fit_merge',
      fileName,
    };
  }

  const text = new TextDecoder('utf-8').decode(bytes);
  if (/<TrainingCenterDatabase\b|<Activities\b|<Lap\b/i.test(text)) {
    return {
      activity: parseTcxActivity(text, { title: baseTitle }),
      format: 'tcx',
      hrMergeSource: 'tcx_merge',
      fileName,
    };
  }
  if (/<gpx\b|<trkpt\b/i.test(text)) {
    return {
      activity: parseGpxActivity(text),
      format: 'gpx',
      hrMergeSource: 'gpx_merge',
      fileName,
    };
  }

  throw new Error(
    isZh
      ? `不支持的文件「${fileName}」，请选择 .gpx / .fit / .tcx 文件。`
      : `Unsupported file "${fileName}". Select a .gpx, .fit, or .tcx file.`,
  );
}
