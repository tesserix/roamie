import { expect, test } from '@jest/globals';
import { adjust, dragSelection, pixels, whole } from '../photo-crop';

test('freeform crop maps a narrow strip of an upright photo to integer pixels', () => {
  expect(pixels({ left: 0, top: 0.7, right: 1, bottom: 0.8 }, 3000, 2000))
    .toEqual({ originX: 0, originY: 1400, width: 3000, height: 200 });
  expect(pixels(whole, 301, 899)).toEqual({ originX: 0, originY: 0, width: 301, height: 899 });
});

test('corners never cross or leave the image, and moving preserves the size', () => {
  expect(adjust(whole, 'tl', -2, -1)).toEqual(whole);
  const strip = adjust(whole, 'br', -2, -2);
  expect(strip.right).toBeGreaterThan(0);
  expect(strip.bottom).toBeGreaterThan(0);
  const moved = adjust(strip, 'move', 2, 2);
  expect(moved.right).toBe(1);
  expect(moved.bottom - moved.top).toBeCloseTo(strip.bottom);
});

test('dragging past an edge and back tracks the finger from its original position', () => {
  const start = { left: .2, right: .8, top: .25, bottom: .75 };
  const drag = dragSelection(start, 'move', 200, 400);
  expect(drag(-100, 300).left).toBe(0);
  expect(drag(-70, 220).left).toBe(0);
  expect(drag(-70, 220).bottom).toBe(1);
  expect(drag(0, 0)).toEqual(start);
  expect(dragSelection(start, 'br', 200, 400)(20, 40))
    .toEqual({ ...start, right: .9, bottom: .85 });
});
