/**
 * What reads have shown of one growing log (X-69): a process stream's, or a
 * file's once it has been waited on (X-69b). Two facts, and the rules for
 * moving them, kept in one place so a process and a file follow exactly the
 * same rules:
 *
 *   - **`lastShown`** — the furthest line a read showed whole, for the
 *     skipped-lines note. The furthest, not the latest: re-reading an early
 *     window does not make later lines unseen.
 *   - **`partialSeen`** — a line still being written that a read showed, and
 *     the byte offset up to which it was shown (X-69 review R3): offset
 *     `line + 1` then starts with the rest of that line, so a reply that
 *     finishes a prompt is never lost. Dropped once a read shows the line whole.
 */
export class LineMemory {
  private readTo = 0;
  private seen: { line: number; pos: number } | undefined;

  /** Remember that a read showed the log up to `line`. */
  noteShown(line: number): void {
    if (line > this.readTo) this.readTo = line;
    if (this.seen && this.seen.line <= this.readTo) this.seen = undefined;
  }

  /** Remember that a read showed line `line` — still being written — up to
   *  byte `pos` of the log (X-69 review R3). Only forward, as a rule: a read
   *  that shows less of the line than an earlier one does not make the rest
   *  unseen. `fromStart` (review R6): this read showed the line from its first
   *  byte, so `pos` is exactly what the agent has now seen — it replaces a
   *  position further in that an excerpt recorded, whose head was never shown;
   *  otherwise the continuation this read offers would skip that head. */
  notePartialSeen(line: number, pos: number, fromStart = false): void {
    if (line <= this.readTo) return;
    const seen = this.seen;
    if (seen && (seen.line > line || (seen.line === line && seen.pos >= pos && !fromStart))) return;
    this.seen = { line, pos };
  }

  /** The line a read showed only in part, and how far. */
  partialSeen(): { line: number; pos: number } | undefined {
    return this.seen ? { ...this.seen } : undefined;
  }

  /** The furthest line a read has shown (0: none yet). */
  lastShown(): number {
    return this.readTo;
  }
}
