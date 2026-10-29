/**
 * Minimal TTF cmap reader - just enough to answer "which codepoints does this
 * font map to a glyph". Supports subtable formats 4 (BMP segments) and 12
 * (sequential groups), which covers every font the app bundles.
 *
 * Shared by the font guards (src/__tests__/iconFontSubset.test.ts and
 * textFontSubset.test.ts). Self-contained on purpose: a font-parsing
 * dependency would be a heavier contract than the ~60 lines it replaces.
 */
'use strict';

const { readFileSync } = require('node:fs');

/** @param {string} fontPath @returns {Set<number>} */
function readMappedCodepoints(fontPath) {
  const buf = readFileSync(fontPath);
  const numTables = buf.readUInt16BE(4);
  let cmapOffset = -1;
  for (let i = 0; i < numTables; i++) {
    const rec = 12 + i * 16;
    if (buf.toString('ascii', rec, rec + 4) === 'cmap') {
      cmapOffset = buf.readUInt32BE(rec + 8);
      break;
    }
  }
  if (cmapOffset < 0) throw new Error(`No cmap table in ${fontPath}`);

  const mapped = new Set();
  const subtableCount = buf.readUInt16BE(cmapOffset + 2);
  for (let i = 0; i < subtableCount; i++) {
    const enc = cmapOffset + 4 + i * 8;
    const subOffset = cmapOffset + buf.readUInt32BE(enc + 4);
    const format = buf.readUInt16BE(subOffset);

    if (format === 4) {
      const segCountX2 = buf.readUInt16BE(subOffset + 6);
      const segCount = segCountX2 / 2;
      const endCodes = subOffset + 14;
      const startCodes = endCodes + segCountX2 + 2;
      const idDeltas = startCodes + segCountX2;
      const idRangeOffsets = idDeltas + segCountX2;
      for (let seg = 0; seg < segCount; seg++) {
        const end = buf.readUInt16BE(endCodes + seg * 2);
        const start = buf.readUInt16BE(startCodes + seg * 2);
        if (start === 0xffff) continue; // terminal segment
        for (let cp = start; cp <= end; cp++) {
          const rangeOffset = buf.readUInt16BE(idRangeOffsets + seg * 2);
          if (rangeOffset === 0) {
            // glyph = cp + idDelta (mod 65536); nonzero unless delta maps to 0.
            // Bitwise AND is the spec-mandated arithmetic here, not a typo'd &&.
            const delta = buf.readInt16BE(idDeltas + seg * 2);
            // eslint-disable-next-line no-bitwise
            if (((cp + delta) & 0xffff) !== 0) mapped.add(cp);
          } else {
            const glyphAddr = idRangeOffsets + seg * 2 + rangeOffset + (cp - start) * 2;
            if (buf.readUInt16BE(glyphAddr) !== 0) mapped.add(cp);
          }
        }
      }
    } else if (format === 12) {
      const nGroups = buf.readUInt32BE(subOffset + 12);
      for (let g = 0; g < nGroups; g++) {
        const rec = subOffset + 16 + g * 12;
        const start = buf.readUInt32BE(rec);
        const end = buf.readUInt32BE(rec + 4);
        for (let cp = start; cp <= end; cp++) mapped.add(cp);
      }
    }
  }
  return mapped;
}

module.exports = { readMappedCodepoints };
