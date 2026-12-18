import type { FileStore } from '../lib/files';
import { fileStore } from '../lib/files';

/** shortcut: a failed delete only leaves a private orphan blob, add a sweep if they accumulate. */
export async function deleteBlobs(pathnames: string[], store: FileStore = fileStore) {
  await Promise.allSettled(pathnames.map((pathname) => store.del(pathname)));
}
