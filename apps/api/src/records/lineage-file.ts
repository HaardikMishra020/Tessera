/**
 * Naming and typing of the stored file a raw record was read from, for the lineage download
 * (R2.24). Uploads store the file under `.../uploads/<runId>/<encoded name>` and record the
 * original name on the run's metadata; the metadata wins, the key is the fallback. A multi-file
 * upload (file sources, Spec 03) stores each file under its content hash and lists the original
 * names in `metadata.files`, matched here by storage key.
 */
export function lineageFileName(storageKey: string, runMetadata: Record<string, unknown>): string {
  const recorded = runMetadata['filename'];
  if (typeof recorded === 'string' && recorded.trim() !== '') return recorded;
  const listed = runMetadata['files'];
  if (Array.isArray(listed)) {
    for (const entry of listed as unknown[]) {
      if (typeof entry !== 'object' || entry === null) continue;
      const { storageKey: key, fileName } = entry as Record<string, unknown>;
      if (key === storageKey && typeof fileName === 'string' && fileName.trim() !== '')
        return fileName;
    }
  }
  const last = storageKey.split('/').pop() ?? '';
  try {
    return decodeURIComponent(last) || 'file';
  } catch {
    return last || 'file';
  }
}

const CONTENT_TYPES: Record<string, string> = {
  csv: 'text/csv',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  json: 'application/json',
  pdf: 'application/pdf',
};

export function lineageFileContentType(fileName: string): string {
  const ext = fileName.toLowerCase().split('.').pop() ?? '';
  return CONTENT_TYPES[ext] ?? 'application/octet-stream';
}

/**
 * A Content-Disposition header that is safe for any file name: an ASCII fallback with quotes,
 * backslashes and control characters replaced, plus the exact name as RFC 5987 `filename*`.
 */
export function attachmentDisposition(fileName: string): string {
  const ascii = Array.from(fileName, (ch) => {
    const code = ch.charCodeAt(0);
    return code < 0x20 || code > 0x7e || ch === '"' || ch === '\\' ? '_' : ch;
  }).join('');
  const encoded = encodeURIComponent(fileName).replace(
    /['()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}
