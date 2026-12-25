/**
 * Lightweight in-memory store for raw imported audio/MIDI blobs per project_id,
 * so PublishModal and ExportModal can upload or bundle the exact user-supplied MP3/WAV/OGG/MIDI
 * without polluting JSON-serializable ProjectData.
 */
export interface LocalProjectMedia {
  songBlob?: Blob;
  songFileName?: string;
  drumsBlob?: Blob;
  drumsFileName?: string;
  previewBlob?: Blob;
  midiBlob?: Blob;
  midiFileName?: string;
  coverDataUrl?: string;
}

const mediaMap = new Map<string, LocalProjectMedia>();

export const MAX_STORAGE_AUDIO_BYTES = 20 * 1024 * 1024; // 20 MB
export const MAX_STORAGE_MIDI_BYTES = 1 * 1024 * 1024; // 1 MB
export const MAX_SONG_DURATION_SEC = 720; // 12 minutes
export const MAX_ZIP_IMPORT_BYTES = 50 * 1024 * 1024; // 50 MB zip package
export const MAX_TEXT_LIMITS = {
  title: 80,
  artist: 80,
  album: 80,
  description: 500,
  changelog: 200,
  comment: 400,
  displayName: 40,
  apiKeyLabel: 48,
} as const;

export function setProjectMedia(projectId: string, patch: Partial<LocalProjectMedia>): void {
  const prev = mediaMap.get(projectId) || {};
  mediaMap.set(projectId, { ...prev, ...patch });
}

export function getProjectMedia(projectId: string): LocalProjectMedia | undefined {
  return mediaMap.get(projectId);
}

/**
 * Maps an arbitrary user filename/MIME to one of the canonical Storage filenames
 * whitelisted by `storage.rules` & `finalizeSongMedia`.
 */
export function resolveCanonicalAudioSlot(
  fileName: string,
  mimeType: string,
  slot: 'song' | 'drums',
): { fileName: string; contentType: string } {
  const lower = (fileName || '').toLowerCase();
  const mime = (mimeType || '').toLowerCase();

  if (slot === 'drums') {
    if (lower.endsWith('.mp3') || mime === 'audio/mpeg' || mime === 'audio/mp3') {
      return { fileName: 'drums.mp3', contentType: 'audio/mpeg' };
    }
    return { fileName: 'drums.ogg', contentType: 'audio/ogg' };
  }

  if (lower.endsWith('.ogg') || mime.includes('ogg')) {
    return { fileName: 'song.ogg', contentType: 'audio/ogg' };
  }
  if (lower.endsWith('.wav') || mime.includes('wav')) {
    return { fileName: 'song.wav', contentType: 'audio/wav' };
  }
  if (lower.endsWith('.m4a') || lower.endsWith('.mp4') || mime.includes('mp4') || mime.includes('aac')) {
    return { fileName: 'song.m4a', contentType: 'audio/mp4' };
  }
  return { fileName: 'song.mp3', contentType: 'audio/mpeg' };
}

export function formatBytesCompact(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 KB';
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
