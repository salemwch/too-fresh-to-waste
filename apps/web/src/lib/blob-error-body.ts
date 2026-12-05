/**
 * A request made with `responseType: 'blob'` (an export, a PDF) receives its
 * error answer as a Blob too, so the API's JSON (`{ code, message, errorId }`)
 * is unreadable to `useFailureCopy` and the page falls back to its generic
 * line with no reference. This reads such a Blob back into the JSON it
 * carries; anything else (already parsed, not JSON, unreadable) is returned
 * as it came.
 */
export async function parseBlobErrorBody(data: unknown): Promise<unknown> {
  if (typeof Blob === 'undefined' || !(data instanceof Blob)) return data;
  try {
    return JSON.parse(await blobText(data)) as unknown;
  } catch {
    return data;
  }
}

/** The Blob's text; `FileReader` where `Blob.text` is missing (older engines, jsdom). */
function blobText(blob: Blob): Promise<string> {
  if (typeof blob.text === 'function') return blob.text();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? new Error('unreadable blob'));
    reader.readAsText(blob);
  });
}
