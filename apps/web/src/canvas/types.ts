import type { AnchorSide, BoardObject } from '@mirro/shared';

export type ToolMode =
  | 'select'
  | 'hand'
  | 'sticky'
  | 'rect'
  | 'ellipse'
  | 'text'
  | 'connector'
  | 'frame';

export interface Camera {
  x: number; // world X offset at screen origin
  y: number; // world Y offset at screen origin
  zoom: number;
}

export interface Point {
  x: number;
  y: number;
}

export interface Bounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export type ResizeHandle = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w';

export interface MarqueeBox {
  startX: number;
  startY: number;
  endX: number;
  endY: number;
}

export interface ConnectorDraft {
  fromId: string | null;
  fromAnchor: AnchorSide;
  startX: number;
  startY: number;
  endX: number;
  endY: number;
}

export interface RemotePresence {
  clientId: number;
  userId: string;
  name: string;
  color: string;
  cursor: Point | null;
  selectedIds: string[];
}

export interface RenderObject extends BoardObject {
  _wrappedLines?: string[];
  _wrappedWidth?: number;
  _wrappedText?: string;
}
