/**
 * How long a saved file's object URL is kept. Firefox and Safari start the
 * download after `click()` returns, so a URL revoked at once can fail it. The
 * URL names only this in-memory file and is released once the download has
 * long started (FileSaver.js waits 40 s).
 */
export const REVOKE_FILE_AFTER_MS = 40_000;

/** Hands the reader `blob` as a download named `fileName`. */
export function saveFile(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), REVOKE_FILE_AFTER_MS);
}
