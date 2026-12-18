export interface Point { x: number; y: number }
export interface Size { width: number; height: number }
export interface Transform extends Point { scale: number }

export function fit(view: Size, image: Size) {
  return Math.min(1, view.width / image.width, view.height / image.height);
}

const limit = (x: number, overflow: number) => {
  const edge = Math.max(0, overflow / 2);
  return Math.min(edge, Math.max(-edge, x));
};

// Coordinates are relative to the centre of the viewport. Keep the image point at 'from'
// under 'to', except when that would expose space beyond an edge.
export function transform(view: Size, image: Size, old: Transform, scale: number, from: Point, to: Point): Transform {
  scale = Math.min(8, Math.max(fit(view, image), scale));
  return {
    scale,
    x: limit(to.x - (from.x - old.x) * scale / old.scale, image.width * scale - view.width),
    y: limit(to.y - (from.y - old.y) * scale / old.scale, image.height * scale - view.height),
  };
}

export function gesture(points: Point[]) {
  const [a, b = a] = points;
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, distance: Math.hypot(a.x - b.x, a.y - b.y) };
}
