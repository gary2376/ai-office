export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface SceneLayout {
  scale: number;
  x: number;
  y: number;
}

export function fitScene(width: number, height: number, sceneWidth: number, sceneHeight: number): SceneLayout {
  const fit = Math.min(width / sceneWidth, height / sceneHeight);
  const quarterScale = Math.max(1, Math.floor(fit * 4) / 4);
  // Prefer crisp integer scaling when the next quarter step adds only 0.25× at 2× and above.
  const integerScale = Math.floor(quarterScale);
  const scale = integerScale >= 2 && quarterScale === integerScale + 0.25 ? integerScale : quarterScale;
  return {
    scale,
    x: Math.floor((width - sceneWidth * scale) / 2),
    y: Math.floor((height - sceneHeight * scale) / 2),
  };
}

export function fitOffice(
  width: number,
  height: number,
  room: { width: number; height: number; meetingRooms: readonly Rect[] },
  panelSize?: 'standard' | 'wide',
): { scene: SceneLayout; panelWidth: number } {
  const scene = fitScene(width, height, room.width, room.height);
  const preferredWidth = panelSize === 'wide' ? 456 : panelSize === 'standard' ? 344 : 0;
  // Keep the office and the left edge of the meeting area visible.
  const panelMinX = scene.x + (Math.min(...room.meetingRooms.map(({ x }) => x)) + 32) * scene.scale;
  const panelWidth = Math.min(preferredWidth, Math.max(0, width - panelMinX));
  return { scene, panelWidth };
}

export function mapSceneRect(rect: Rect, layout: SceneLayout): Rect {
  return {
    x: layout.x + rect.x * layout.scale,
    y: layout.y + rect.y * layout.scale,
    w: rect.w * layout.scale,
    h: rect.h * layout.scale,
  };
}

export function deskLabelRect(desk: Rect): Rect {
  const height = 7;
  const gap = 7;
  return { x: desk.x, y: desk.y - gap - height, w: desk.w, h: height };
}

export const bubbleTailHeight = 3;

export function deskBubbleRect(desk: Rect, sceneWidth: number): Rect {
  const width = 112;
  const height = 10;
  const center = desk.x + Math.floor(desk.w / 2);
  return {
    x: Math.max(0, Math.min(center - width / 2, sceneWidth - width)),
    y: desk.y - height - bubbleTailHeight,
    w: width,
    h: height,
  };
}

const graphemes = new Intl.Segmenter('zh-TW', { granularity: 'grapheme' });

export function truncateText(text: string, limit: number): string {
  const characters = Array.from(graphemes.segment(text), ({ segment }) => segment);
  return characters.length > limit ? characters.slice(0, limit - 1).join('') + '…' : text;
}

export function bubbleText(doing: string): string {
  return truncateText(doing, 18);
}
