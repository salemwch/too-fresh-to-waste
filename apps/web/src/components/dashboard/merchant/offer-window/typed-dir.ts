/**
 * The `dir` of a box that shows what the merchant typed (DESIGN.md §13.19):
 * `auto` once there is text, so a Latin name in the Arabic window keeps its
 * punctuation in place and truncates at its own end; nothing while it is
 * empty, because `auto` over no text resolves to left-to-right and would move
 * an empty Arabic box's caret and placeholder to the wrong side.
 */
export function typedDir(text: string | null | undefined): 'auto' | undefined {
  return text?.trim() ? 'auto' : undefined;
}
