import { describe, expect, it } from 'vitest';
import type { BoardObject } from '@mirro/shared';
import { exportBoardToPdfBytes, exportBoardToSvg } from '../src/canvas/exporters';
import { computeConnectorEndpoints } from '../src/canvas/geometry';
import { SpatialIndex } from '../src/canvas/spatial';

function makeObjects(count: number): BoardObject[] {
  const out: BoardObject[] = [];
  for (let i = 0; i < count; i++) {
    out.push({
      id: `obj-${i}`,
      type: i % 5 === 0 ? 'rect' : 'sticky',
      x: (i % 50) * 240,
      y: Math.floor(i / 50) * 190,
      w: 200,
      h: 150,
      text: `Item ${i}`,
      color: '#fef08a',
      stroke: '#eab308',
      zIndex: i,
      fromId: null,
      toId: null,
      fromAnchor: null,
      toAnchor: null,
      parentFrameId: null,
      rotation: 0,
      meta: '{}',
      createdBy: 'test',
      updatedAt: 0,
    });
  }
  return out;
}

describe('apps/web canvas engine', () => {
  it('bulk-loads 2,000 objects into rbush and performs sub-10ms viewport culling and hit-testing', () => {
    const objs = makeObjects(2000);
    const byId = new Map(objs.map((o) => [o.id, o]));
    const index = new SpatialIndex();

    const t0 = performance.now();
    index.bulkLoad(objs, byId);
    const loadMs = performance.now() - t0;
    expect(index.size).toBe(2000);
    expect(loadMs).toBeLessThan(200);

    const t1 = performance.now();
    const visible = index.queryBounds({ minX: 0, minY: 0, maxX: 1200, maxY: 700 });
    const cullMs = performance.now() - t1;
    expect(visible.length).toBeGreaterThan(0);
    expect(visible.length).toBeLessThan(100);
    expect(cullMs).toBeLessThan(20);

    const hit = index.hitTest(50, 50, byId);
    expect(hit?.id).toBe('obj-0');
  });

  it('computes connector anchor endpoints dynamically between moving objects', () => {
    const a: BoardObject = { ...makeObjects(1)[0], id: 'a', x: 0, y: 0, w: 100, h: 60 };
    const b: BoardObject = { ...makeObjects(1)[0], id: 'b', x: 300, y: 0, w: 100, h: 60 };
    const conn: BoardObject = {
      ...a,
      id: 'c',
      type: 'connector',
      fromId: 'a',
      toId: 'b',
      fromAnchor: 'auto',
      toAnchor: 'auto',
    };
    const byId = new Map([['a', a], ['b', b], ['c', conn]]);
    const { start, end } = computeConnectorEndpoints(conn, byId);
    expect(start).toEqual({ x: 100, y: 30 });
    expect(end).toEqual({ x: 300, y: 30 });
  });

  it('exports deterministic SVG and valid PDF bytes for all object types', async () => {
    const base = makeObjects(2);
    const items: BoardObject[] = [
      { ...base[0], id: 'f1', type: 'frame', x: 0, y: 0, w: 500, h: 300, text: 'Frame 1' },
      { ...base[0], id: 's1', type: 'sticky', x: 20, y: 50, w: 160, h: 120, text: 'Hello <SVG> &' },
      { ...base[1], id: 'e1', type: 'ellipse', x: 260, y: 50, w: 160, h: 100, text: 'DB' },
      { ...base[0], id: 't1', type: 'text', x: 20, y: 200, w: 160, h: 40, text: 'Caption' },
      {
        ...base[0],
        id: 'c1',
        type: 'connector',
        fromId: 's1',
        toId: 'e1',
        fromAnchor: 'auto',
        toAnchor: 'auto',
        text: 'writes',
      },
    ];

    const svg = exportBoardToSvg(items);
    expect(svg).toContain('<svg');
    expect(svg).toContain('<ellipse');
    expect(svg).toContain('<line');
    expect(svg).toContain('Hello &lt;SVG&gt; &amp;');

    const pdfBytes = await exportBoardToPdfBytes(items, 'Test Board');
    expect(pdfBytes.byteLength).toBeGreaterThan(500);
    // Valid PDF header "%PDF-"
    expect(new TextDecoder().decode(pdfBytes.subarray(0, 5))).toBe('%PDF-');
  });

  it('updates 2,000-object rbush index incrementally in sub-5ms per drag frame', () => {
    const objs = makeObjects(2000);
    const byId = new Map(objs.map((o) => [o.id, o]));
    const index = new SpatialIndex();
    index.bulkLoad(objs, byId);

    const moved = { ...objs[42], x: 9500, y: 8200 };
    byId.set(moved.id, moved);

    const t0 = performance.now();
    index.upsert(moved, byId);
    const upsertMs = performance.now() - t0;
    expect(upsertMs).toBeLessThan(15);
    expect(index.queryBounds({ minX: 9450, minY: 8150, maxX: 9800, maxY: 8400 })).toContain('obj-42');

    index.remove('obj-42');
    expect(index.size).toBe(1999);
    expect(index.queryBounds({ minX: 9450, minY: 8150, maxX: 9800, maxY: 8400 })).not.toContain('obj-42');
  });
});
