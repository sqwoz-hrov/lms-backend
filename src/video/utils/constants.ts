import * as path from 'path';

export const DEFAULT_TMP_DIR = path.resolve(process.cwd(), 'data', 'tmp');
export const DEFAULT_GZIP_TMP_DIR = path.resolve(process.cwd(), 'data', 'tmp', 'gzip');

export const STALE_UPLOAD_AGE_MS = 24 * 60 * 60 * 1000;
