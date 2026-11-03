const HTML_ESCAPES: Readonly<Record<string, string>> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

/** Text placed into email HTML. Input reaches it as plain text (the sanitizer decodes entities). */
export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, char => HTML_ESCAPES[char] ?? char);
}

/**
 * Multi-line text placed into email HTML: escaped, then each line break
 * (`\r\n`, `\r` or `\n`) shown as `<br />`, since HTML collapses them.
 */
export function escapeHtmlWithBreaks(value: string): string {
  return escapeHtml(value).replace(/\r\n|\r|\n/g, '<br />');
}
