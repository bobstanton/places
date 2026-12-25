export class SpatialBuckets<T> {
  private readonly rows = new Map<number, Map<number, T[]>>();

  add(row: number, column: number, item: T): void {
    let cells = this.rows.get(row);

    if (!cells) {
      cells = new Map();
      this.rows.set(row, cells);
    }

    const bucket = cells.get(column);

    if (bucket) bucket.push(item);
    else cells.set(column, [item]);
  }

  visit(row: number, column: number, rowSpan: number, columnSpan: number, visitor: (item: T) => boolean | void): boolean {
    for (let dr = -rowSpan; dr <= rowSpan; dr++) {
      const cells = this.rows.get(row + dr);

      if (!cells) continue;
      for (let dc = -columnSpan; dc <= columnSpan; dc++) {
        const bucket = cells.get(column + dc);

        if (!bucket) continue;
        for (const item of bucket) {
          if (visitor(item) === true) return true;
        }
      }
    }

    return false;
  }

  get size(): number {
    let count = 0;

    for (const row of this.rows.values()) count += row.size;

    return count;
  }

  clear(): void {
    this.rows.clear();
  }
}
