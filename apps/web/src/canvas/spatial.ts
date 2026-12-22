import RBush from 'rbush';
import type { BoardObject } from '@mirro/shared';
import { computeConnectorEndpoints, distanceToSegment, getObjectBounds } from './geometry';
import type { Bounds } from './types';

interface SpatialEntry extends Bounds {
  id: string;
}

/**
 * R-tree spatial index backed by `rbush` providing O(log N + K) viewport
 * frustum culling and fast pointer hit-testing at 2,000+ objects.
 */
export class SpatialIndex {
  private tree = new RBush<SpatialEntry>();
  private entries = new Map<string, SpatialEntry>();

  bulkLoad(objects: BoardObject[], objectsById: Map<string, BoardObject>): void {
    this.tree.clear();
    this.entries.clear();
    const items: SpatialEntry[] = objects.map((obj) => {
      const b = getObjectBounds(obj, objectsById);
      const entry: SpatialEntry = { ...b, id: obj.id };
      this.entries.set(obj.id, entry);
      return entry;
    });
    // STR bulk packing is dramatically faster than N individual inserts
    this.tree.load(items);
  }

  upsert(obj: BoardObject, objectsById: Map<string, BoardObject>): void {
    const prev = this.entries.get(obj.id);
    if (prev) {
      this.tree.remove(prev);
    }
    const b = getObjectBounds(obj, objectsById);
    const entry: SpatialEntry = { ...b, id: obj.id };
    this.entries.set(obj.id, entry);
    this.tree.insert(entry);
  }

  remove(id: string): void {
    const prev = this.entries.get(id);
    if (prev) {
      this.tree.remove(prev);
      this.entries.delete(id);
    }
  }

  queryBounds(bounds: Bounds): string[] {
    return this.tree.search(bounds).map((e) => e.id);
  }

  hitTest(
    wx: number,
    wy: number,
    objectsById: Map<string, BoardObject>,
    tolerance = 6,
  ): BoardObject | null {
    const candidates = this.tree
      .search({
        minX: wx - tolerance,
        minY: wy - tolerance,
        maxX: wx + tolerance,
        maxY: wy + tolerance,
      })
      .map((e) => objectsById.get(e.id))
      .filter((o): o is BoardObject => Boolean(o));

    if (candidates.length === 0) return null;

    // Sort topmost first: normal shapes/stickies/text -> connectors -> frames behind
    candidates.sort((a, b) => {
      const layer = (o: BoardObject) => (o.type === 'frame' ? 0 : o.type === 'connector' ? 1 : 2);
      const la = layer(a);
      const lb = layer(b);
      if (la !== lb) return lb - la;
      return b.zIndex - a.zIndex;
    });

    for (const obj of candidates) {
      if (obj.type === 'connector') {
        const { start, end } = computeConnectorEndpoints(obj, objectsById);
        if (distanceToSegment(wx, wy, start.x, start.y, end.x, end.y) <= tolerance + 4) {
          return obj;
        }
        continue;
      }
      if (obj.type === 'ellipse') {
        const rx = Math.max(1, obj.w / 2);
        const ry = Math.max(1, obj.h / 2);
        const cx = obj.x + rx;
        const cy = obj.y + ry;
        const norm = ((wx - cx) * (wx - cx)) / (rx * rx) + ((wy - cy) * (wy - cy)) / (ry * ry);
        if (norm <= 1.08) return obj;
        continue;
      }
      if (wx >= obj.x && wx <= obj.x + obj.w && wy >= obj.y && wy <= obj.y + obj.h) {
        return obj;
      }
    }

    return null;
  }

  get size(): number {
    return this.entries.size;
  }
}
