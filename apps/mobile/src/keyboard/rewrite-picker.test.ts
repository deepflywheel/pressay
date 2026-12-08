import { describe, expect, it } from 'vitest';
import {
  REWRITE_CANCEL,
  REWRITE_GAP,
  REWRITE_RING_RADIUS,
  REWRITE_RING_TOP,
  REWRITE_RING_WIDTH,
  rewriteArc,
  rewriteBlockAt,
} from './geometry';

const WIDTH = 360;
const HEIGHT = 280;

describe('rewrite range picker geometry (Typeless Android, 360×280)', () => {
  it('the ring tops out at the midline and bends down toward both edges', () => {
    const arc = rewriteArc(WIDTH, HEIGHT);
    const outerTopAt = (dx: number) => arc.centerY - Math.sqrt(REWRITE_RING_RADIUS ** 2 - dx ** 2);

    expect(outerTopAt(0)).toBe(HEIGHT - REWRITE_RING_TOP);
    // Measured on Typeless: the outer edge sinks about 25 at the screen edges.
    expect(outerTopAt(WIDTH / 2) - outerTopAt(0)).toBeCloseTo(24.6, 0);
    // The round ends leave the gap at the midline.
    expect(arc.capRightX - arc.capLeftX).toBe(REWRITE_GAP + REWRITE_RING_WIDTH);
    // Labels turn along the ring: the left one rises toward the midline, the right one falls away from it.
    expect(arc.labels[0].rotateDeg).toBeLessThan(0);
    expect(arc.labels[1].rotateDeg).toBeCloseTo(-arc.labels[0].rotateDeg);
  });

  it('hits: the cancel circle and the midline gap cancel, either half picks its range', () => {
    const arc = rewriteArc(WIDTH, HEIGHT);

    expect(rewriteBlockAt(WIDTH, HEIGHT, arc.labels[0].x, arc.labels[0].y)).toBe(0);
    expect(rewriteBlockAt(WIDTH, HEIGHT, arc.labels[1].x, arc.labels[1].y)).toBe(1);
    // Above a segment still lands on it.
    expect(rewriteBlockAt(WIDTH, HEIGHT, 60, 20)).toBe(0);
    expect(rewriteBlockAt(WIDTH, HEIGHT, WIDTH / 2, arc.labels[0].y)).toBe(-1);
    // The "Help me write" key's corner and the bottom center are inside the large cancel circle.
    expect(rewriteBlockAt(WIDTH, HEIGHT, 40, HEIGHT - 40)).toBe(-1);
    expect(rewriteBlockAt(WIDTH, HEIGHT, WIDTH / 2, HEIGHT - REWRITE_CANCEL.active.top + 2)).toBe(
      -1,
    );
  });
});
