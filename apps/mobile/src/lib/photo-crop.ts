// Fractions of the upright photo, independent of display size and orientation.
export type Selection = { left: number; top: number; right: number; bottom: number };
export type Handle = 'tl' | 'tr' | 'bl' | 'br' | 'move';
export const whole: Selection = { left: 0, top: 0, right: 1, bottom: 1 };
const clamp = (x: number, min: number, max: number) => Math.min(max, Math.max(min, x));

export function adjust(box: Selection, handle: Handle, dx: number, dy: number): Selection {
  const { left, right, top, bottom } = box;
  if (handle === 'move') {
    const x = clamp(dx, -left, 1 - right);
    const y = clamp(dy, -top, 1 - bottom);
    return { left: left + x, top: top + y, right: right + x, bottom: bottom + y };
  }
  return {
    left: handle.endsWith('l') ? clamp(left + dx, 0, right - 0.08) : left,
    right: handle.endsWith('r') ? clamp(right + dx, left + 0.08, 1) : right,
    top: handle.startsWith('t') ? clamp(top + dy, 0, bottom - 0.08) : top,
    bottom: handle.startsWith('b') ? clamp(bottom + dy, top + 0.08, 1) : bottom,
  };
}

export function pixels(box: Selection, width: number, height: number) {
  const originX = clamp(Math.round(box.left * width), 0, width - 1);
  const originY = clamp(Math.round(box.top * height), 0, height - 1);
  return {
    originX, originY,
    width: clamp(Math.round(box.right * width) - originX, 1, width - originX),
    height: clamp(Math.round(box.bottom * height) - originY, 1, height - originY),
  };
}

// PanResponder reports cumulative screen distances. Never integrate deltas
// against a selection already clamped at the photo edge.
export function dragSelection(start: Selection, handle: Handle, width: number, height: number) {
  return (dx: number, dy: number) => adjust(start, handle, dx / width, dy / height);
}
