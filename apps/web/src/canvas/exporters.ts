import { PDFDocument, rgb, StandardFonts } from 'pdf-lib';
import type { BoardObject } from '@mirro/shared';
import { computeConnectorEndpoints, computeObjectsBoundingBox } from './geometry';

function escapeXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function hexToRgb(hex: string, fallback: [number, number, number] = [0.95, 0.96, 0.98]) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return rgb(fallback[0], fallback[1], fallback[2]);
  const n = parseInt(m[1], 16);
  return rgb(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255);
}

function sortForExport(objects: BoardObject[]): BoardObject[] {
  const layer = (o: BoardObject) => (o.type === 'frame' ? 0 : o.type === 'connector' ? 1 : 2);
  return [...objects].sort((a, b) => layer(a) - layer(b) || a.zIndex - b.zIndex);
}

/**
 * Deterministic pure-TypeScript SVG serializer supporting all 6 object types.
 */
export function exportBoardToSvg(objects: BoardObject[]): string {
  const byId = new Map(objects.map((o) => [o.id, o]));
  const bounds = computeObjectsBoundingBox(objects, byId) ?? {
    minX: 0,
    minY: 0,
    maxX: 800,
    maxY: 600,
  };
  const pad = 40;
  const vbX = bounds.minX - pad;
  const vbY = bounds.minY - pad;
  const vbW = Math.max(200, bounds.maxX - bounds.minX + pad * 2);
  const vbH = Math.max(200, bounds.maxY - bounds.minY + pad * 2);

  const elements: string[] = [];
  for (const obj of sortForExport(objects)) {
    if (obj.type === 'connector') {
      const { start, end } = computeConnectorEndpoints(obj, byId);
      elements.push(
        `<line x1="${start.x.toFixed(1)}" y1="${start.y.toFixed(1)}" x2="${end.x.toFixed(1)}" y2="${end.y.toFixed(1)}" stroke="${escapeXml(obj.stroke || '#475569')}" stroke-width="2" marker-end="url(#arrow)" />`,
      );
      if (obj.text) {
        const mx = (start.x + end.x) / 2;
        const my = (start.y + end.y) / 2;
        elements.push(
          `<text x="${mx.toFixed(1)}" y="${(my - 6).toFixed(1)}" font-family="Inter, sans-serif" font-size="12" text-anchor="middle" fill="#334155">${escapeXml(obj.text)}</text>`,
        );
      }
      continue;
    }

    if (obj.type === 'ellipse') {
      elements.push(
        `<ellipse cx="${(obj.x + obj.w / 2).toFixed(1)}" cy="${(obj.y + obj.h / 2).toFixed(1)}" rx="${(obj.w / 2).toFixed(1)}" ry="${(obj.h / 2).toFixed(1)}" fill="${escapeXml(obj.color)}" stroke="${escapeXml(obj.stroke)}" stroke-width="1.5" />`,
      );
    } else if (obj.type === 'frame') {
      elements.push(
        `<rect x="${obj.x.toFixed(1)}" y="${obj.y.toFixed(1)}" width="${obj.w.toFixed(1)}" height="${obj.h.toFixed(1)}" rx="10" fill="${escapeXml(obj.color)}" stroke="${escapeXml(obj.stroke)}" stroke-width="1.5" stroke-dasharray="6,4" />`,
      );
    } else if (obj.type === 'sticky' || obj.type === 'rect') {
      elements.push(
        `<rect x="${obj.x.toFixed(1)}" y="${obj.y.toFixed(1)}" width="${obj.w.toFixed(1)}" height="${obj.h.toFixed(1)}" rx="6" fill="${escapeXml(obj.color)}" stroke="${escapeXml(obj.stroke)}" stroke-width="1.5" />`,
      );
    }

    if (obj.text) {
      const tx = obj.type === 'frame' || obj.type === 'sticky' || obj.type === 'text'
        ? obj.x + 14
        : obj.x + obj.w / 2;
      const ty = obj.type === 'frame' ? obj.y + 28 : obj.y + obj.h / 2;
      const anchor = obj.type === 'frame' || obj.type === 'sticky' || obj.type === 'text' ? 'start' : 'middle';
      elements.push(
        `<text x="${tx.toFixed(1)}" y="${ty.toFixed(1)}" font-family="Inter, sans-serif" font-size="${obj.type === 'text' ? 18 : 13}" text-anchor="${anchor}" fill="#0f172a">${escapeXml(obj.text.replace(/\n/g, ' '))}</text>`,
      );
    }
  }

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vbX.toFixed(1)} ${vbY.toFixed(1)} ${vbW.toFixed(1)} ${vbH.toFixed(1)}" width="${Math.round(vbW)}" height="${Math.round(vbH)}">`,
    `<defs><marker id="arrow" markerWidth="10" markerHeight="7" refX="9" refY="3.5" orient="auto"><polygon points="0 0, 10 3.5, 0 7" fill="#475569" /></marker></defs>`,
    `<rect x="${vbX.toFixed(1)}" y="${vbY.toFixed(1)}" width="${vbW.toFixed(1)}" height="${vbH.toFixed(1)}" fill="#f8fafc" />`,
    ...elements,
    `</svg>`,
  ].join('\n');
}

/**
 * Generates a vector PDF document containing all board objects using pdf-lib.
 */
export async function exportBoardToPdfBytes(objects: BoardObject[], title = 'Mirro Board'): Promise<Uint8Array> {
  const byId = new Map(objects.map((o) => [o.id, o]));
  const bounds = computeObjectsBoundingBox(objects, byId) ?? {
    minX: 0,
    minY: 0,
    maxX: 800,
    maxY: 600,
  };
  const pad = 48;
  const pageW = Math.max(400, bounds.maxX - bounds.minX + pad * 2);
  const pageH = Math.max(300, bounds.maxY - bounds.minY + pad * 2 + 30);

  const pdfDoc = await PDFDocument.create();
  pdfDoc.setTitle(title);
  const page = pdfDoc.addPage([pageW, pageH]);
  const font = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const fontBold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);

  // Page background & title
  page.drawRectangle({ x: 0, y: 0, width: pageW, height: pageH, color: rgb(0.973, 0.98, 0.988) });
  page.drawText(title, {
    x: 20,
    y: pageH - 24,
    size: 14,
    font: fontBold,
    color: rgb(0.06, 0.09, 0.16),
  });

  const toPdfX = (wx: number) => wx - bounds.minX + pad;
  const toPdfY = (wy: number, h = 0) => pageH - 30 - (wy - bounds.minY + pad + h);

  for (const obj of sortForExport(objects)) {
    if (obj.type === 'connector') {
      const { start, end } = computeConnectorEndpoints(obj, byId);
      page.drawLine({
        start: { x: toPdfX(start.x), y: toPdfY(start.y) },
        end: { x: toPdfX(end.x), y: toPdfY(end.y) },
        thickness: 1.5,
        color: hexToRgb(obj.stroke, [0.28, 0.33, 0.41]),
      });
      continue;
    }

    const px = toPdfX(obj.x);
    const py = toPdfY(obj.y, obj.h);

    if (obj.type === 'ellipse') {
      page.drawEllipse({
        x: px + obj.w / 2,
        y: py + obj.h / 2,
        xScale: obj.w / 2,
        yScale: obj.h / 2,
        color: hexToRgb(obj.color, [0.95, 0.91, 1]),
        borderColor: hexToRgb(obj.stroke, [0.58, 0.2, 0.92]),
        borderWidth: 1.2,
      });
    } else if (obj.type !== 'text') {
      page.drawRectangle({
        x: px,
        y: py,
        width: obj.w,
        height: obj.h,
        color: hexToRgb(obj.color, [0.94, 0.96, 0.98]),
        borderColor: hexToRgb(obj.stroke, [0.58, 0.64, 0.72]),
        borderWidth: 1.2,
      });
    }

    if (obj.text) {
      const clean = obj.text.replace(/\r?\n/g, ' ').replace(/[^\x20-\x7E]/g, ' ').slice(0, 80);
      page.drawText(clean, {
        x: px + 10,
        y: obj.type === 'frame' ? py + obj.h - 20 : py + obj.h / 2 - 4,
        size: obj.type === 'text' ? 14 : 10,
        font: obj.type === 'frame' ? fontBold : font,
        color: rgb(0.06, 0.09, 0.16),
        maxWidth: Math.max(20, obj.w - 20),
      });
    }
  }

  return pdfDoc.save();
}

function triggerDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function downloadBoardPng(objects: BoardObject[], filename = 'mirro-board.png'): Promise<void> {
  const byId = new Map(objects.map((o) => [o.id, o]));
  const bounds = computeObjectsBoundingBox(objects, byId) ?? {
    minX: 0,
    minY: 0,
    maxX: 800,
    maxY: 600,
  };
  const scale = 2;
  const pad = 48;
  const w = Math.max(300, bounds.maxX - bounds.minX + pad * 2);
  const h = Math.max(200, bounds.maxY - bounds.minY + pad * 2);

  const svg = exportBoardToSvg(objects);
  const svgBlob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' });
  const url = URL.createObjectURL(svgBlob);

  await new Promise<void>((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(w * scale);
      canvas.height = Math.round(h * scale);
      const ctx = canvas.getContext('2d')!;
      ctx.fillStyle = '#f8fafc';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      URL.revokeObjectURL(url);
      canvas.toBlob((blob) => {
        if (blob) triggerDownload(blob, filename);
        resolve();
      }, 'image/png');
    };
    img.onerror = (err) => {
      URL.revokeObjectURL(url);
      reject(err);
    };
    img.src = url;
  });
}

export function downloadBoardSvg(objects: BoardObject[], filename = 'mirro-board.svg'): void {
  const svg = exportBoardToSvg(objects);
  triggerDownload(new Blob([svg], { type: 'image/svg+xml;charset=utf-8' }), filename);
}

export async function downloadBoardPdf(
  objects: BoardObject[],
  title = 'Mirro Board',
  filename = 'mirro-board.pdf',
): Promise<void> {
  const bytes = await exportBoardToPdfBytes(objects, title);
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  triggerDownload(new Blob([copy.buffer], { type: 'application/pdf' }), filename);
}
