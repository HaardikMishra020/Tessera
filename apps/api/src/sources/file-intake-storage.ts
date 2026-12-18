import type { StorageEngine } from 'multer';

/**
 * Multer storage for `POST /sources/:id/files`: keeps each file in memory up to `retainBytes` and
 * only counts the bytes of a larger one, so an oversized file is refused on its own (R3.11)
 * instead of aborting the whole request as multer's `fileSize` limit would. A file past the limit
 * arrives with its true `size` and an empty `buffer`.
 */
export function boundedMemoryStorage(retainBytes: number): StorageEngine {
  return {
    _handleFile(_req, file, callback) {
      const chunks: Buffer[] = [];
      let size = 0;
      let oversized = false;
      file.stream.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (oversized) return;
        if (size > retainBytes) {
          oversized = true;
          chunks.length = 0;
          return;
        }
        chunks.push(chunk);
      });
      file.stream.once('error', (e: Error) => callback(e));
      file.stream.once('end', () =>
        callback(null, { size, buffer: oversized ? Buffer.alloc(0) : Buffer.concat(chunks) }),
      );
    },
    _removeFile(_req, file, callback) {
      file.buffer = Buffer.alloc(0);
      callback(null);
    },
  };
}
