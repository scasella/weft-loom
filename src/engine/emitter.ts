/**
 * End of the part of a range that has something to point at: ".\n\n" is boxed as
 * ".", not as the blank line after it. A range of only newlines keeps its first.
 */
export function visibleEnd(text: string, start: number, end: number): number {
  let e = end;
  while (e > start + 1 && text[e - 1] === "\n") e--;
  return e;
}

export class Emitter<A extends unknown[]> {
  private subs = new Set<(...args: A) => void>();
  on(cb: (...args: A) => void): () => void {
    this.subs.add(cb);
    return () => void this.subs.delete(cb);
  }
  emit(...args: A) {
    for (const cb of [...this.subs]) cb(...args);
  }
  clear() {
    this.subs.clear();
  }
}
