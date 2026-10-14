import * as React from 'react';

import { formatEmailText } from './locale';

/** `**bold**` segments as <strong>, the rest as text, after filling placeholders. */
export function richText(template: string, params: Readonly<Record<string, string>> = {}) {
  // Split on the catalog's markers first, then fill each part: a user's value
  // containing ** is shown as typed and never becomes markup.
  const parts = template.split(/\*\*(.+?)\*\*/g).map(part => formatEmailText(part, params));
  return parts.map((part, index) =>
    // split() puts the captured (bold) groups at odd indexes.
    index % 2 === 1 ? (
      <strong key={index}>{part}</strong>
    ) : (
      <React.Fragment key={index}>{part}</React.Fragment>
    ),
  );
}

/** A plain-text email body: placeholders filled, bold markers removed, lines joined. */
export function plainTextEmail(
  lines: readonly string[],
  params: Readonly<Record<string, string>> = {},
): string {
  // Markers are removed before values are filled, so user values keep their text.
  return lines
    .map(line => formatEmailText(line.replace(/\*\*(.+?)\*\*/g, '$1'), params))
    .join('\n');
}
