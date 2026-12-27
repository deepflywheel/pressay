import { describe, expect, it } from 'vitest';

import {
  ALERT_GAP,
  CAPSULE_HIT_SIZE,
  SURFACE_BOTTOM_GAP,
  desktopNoticeBounds,
  anchoredSurfaceX,
  capsuleAlertBounds,
  surfaceAnchorFrame,
} from '../../src/main/windows/surface-geometry.js';

const WORK_AREA = { x: 0, y: 25, width: 1512, height: 920 };

/** A screen at the bottom with Dock/Taskbar: The available workspace is 70 units shorter than the physical boundary. */
const DISPLAY = {
  bounds: { x: 0, y: 0, width: 1512, height: 1015 },
  workArea: WORK_AREA,
};

/** Left-side Dock's negative coordinate sub-screen: The physical center is intentionally different from the available area center. */
const SIDE_DOCK_DISPLAY = {
  bounds: { x: -1920, y: 240, width: 1920, height: 1080 },
  workArea: { x: -1840, y: 265, width: 1840, height: 1055 },
};

const bottomOf = (frame: { y: number; height: number }): number => frame.y + frame.height;

/** Dock Resident Display: The system retains the strip, with the usable area 70 units shorter than the physical boundary, and the upper edge of the Dock elevated by 4 units. */
const DOCK_TOP = 941;

/**
 * Dock Auto-Hide: The system expands the entire strip, with the lower edge of the usable area coinciding with the physical bottom edge.
 *
 * This screen is crucial for regression testing—only the boolean version is tested here, and both branches yield the same result.
 * Therefore, "Dock rises" has no effect at all under automatic hiding.
 */
const RELEASED_DISPLAY = {
  bounds: { x: 0, y: 0, width: 1512, height: 1015 },
  workArea: { x: 0, y: 25, width: 1512, height: 990 },
};

describe('胶囊落位框', () => {
  it('系统栏在场：两个平台的底边都停在它的上沿', () => {
    expect(bottomOf(surfaceAnchorFrame(DISPLAY, 'darwin', DOCK_TOP))).toBe(DOCK_TOP);
    expect(bottomOf(surfaceAnchorFrame(DISPLAY, 'win32', DOCK_TOP))).toBe(DOCK_TOP);
  });

  it('系统栏不在场（自动隐藏或全屏）：两个平台的底边都落到物理边界', () => {
    expect(bottomOf(surfaceAnchorFrame(DISPLAY, 'darwin', null))).toBe(1015);
    expect(bottomOf(surfaceAnchorFrame(DISPLAY, 'win32', null))).toBe(1015);
  });

  it('可用区域让出整条带之后，在场仍然把表面抬到系统栏之上', () => {
    expect(bottomOf(RELEASED_DISPLAY.workArea)).toBe(bottomOf(RELEASED_DISPLAY.bounds));
    const revealed = surfaceAnchorFrame(RELEASED_DISPLAY, 'darwin', 945);
    const hidden = surfaceAnchorFrame(RELEASED_DISPLAY, 'darwin', null);

    expect(bottomOf(revealed)).toBe(945);
    expect(bottomOf(hidden)).toBe(1015);
    expect(bottomOf(revealed)).toBeLessThan(bottomOf(hidden));
  });

  it('上沿越出这块屏就钳回屏内：错误的落点不得把表面甩出可见区域', () => {
    expect(bottomOf(surfaceAnchorFrame(DISPLAY, 'darwin', 99_999))).toBe(1015);
    expect(bottomOf(surfaceAnchorFrame(DISPLAY, 'darwin', -500))).toBe(WORK_AREA.y);
  });

  it('侧置 Dock 不占底边即视为不在场，底边照旧落物理边界', () => {
    const frame = surfaceAnchorFrame(SIDE_DOCK_DISPLAY, 'darwin', null);

    expect(bottomOf(frame)).toBe(bottomOf(SIDE_DOCK_DISPLAY.bounds));
  });

  it.each(['darwin', 'win32'] as const)(
    'centers the capsule and notice on a negative-coordinate display with a side bar on %s',
    (platform) => {
      for (const x of [-1920, -1840]) {
        const workArea = { ...SIDE_DOCK_DISPLAY.workArea, x };
        const frame = surfaceAnchorFrame({ ...SIDE_DOCK_DISPLAY, workArea }, platform, null);
        expect(frame.x).toBe(SIDE_DOCK_DISPLAY.bounds.x);
        expect(frame.width).toBe(SIDE_DOCK_DISPLAY.bounds.width);
        const width = CAPSULE_HIT_SIZE.width;
        expect(anchoredSurfaceX(frame, workArea, width) + width / 2).toBe(-960);
        const notice = desktopNoticeBounds(frame, { width: 444, height: 100 }, workArea, 12);
        expect(notice.x + notice.width / 2).toBe(-960);
      }
    },
  );

  it('落点从物理中心起算，但重摆仍夹在侧置 Dock 之外', () => {
    const width = 116;

    expect(anchoredSurfaceX(SIDE_DOCK_DISPLAY.bounds, SIDE_DOCK_DISPLAY.workArea, width)).toBe(
      -1018,
    );
    // When the side-mounted Dock extends beyond the physical center, the drop point is clipped back to the left edge of the clickable area instead of being hidden beneath the Dock.
    const wideDock = { x: -1000, y: 265, width: 1000, height: 1055 };

    expect(anchoredSurfaceX(SIDE_DOCK_DISPLAY.bounds, wideDock, width)).toBe(wideDock.x);
  });
});

describe('翻译选择浮层摆位', () => {
  it('回执对齐胶囊中线并完整浮在其上方', () => {
    const host = { x: 698, y: 950, width: 116, height: 32 };
    const size = { width: 320, height: 96 };
    const bounds = capsuleAlertBounds(host, size, WORK_AREA);

    expect(bounds.x + bounds.width / 2).toBe(host.x + host.width / 2);
    expect(bounds.y + bounds.height).toBe(host.y - ALERT_GAP);
  });

  it('上方放不下才翻到下方，且不越出可用工作区', () => {
    const host = { x: 698, y: WORK_AREA.y + 10, width: 116, height: 32 };
    const bounds = capsuleAlertBounds(host, { width: 320, height: 96 }, WORK_AREA);

    expect(bounds.y).toBe(host.y + host.height + ALERT_GAP);
    expect(bounds.y + bounds.height).toBeLessThanOrEqual(WORK_AREA.y + WORK_AREA.height);
  });

  it('横向夹在可用工作区内：越出去的部分既看不见也点不到', () => {
    const nearRight = { x: WORK_AREA.width - 40, y: 700, width: 116, height: 32 };
    const bounds = capsuleAlertBounds(nearRight, { width: 320, height: 96 }, WORK_AREA);

    expect(bounds.x + bounds.width).toBe(WORK_AREA.x + WORK_AREA.width);
  });
});

describe('桌面通知固定下缘', () => {
  const inset = 12;
  it.each(['darwin', 'win32'] as const)(
    '两个平台均按标准胶囊高度与双倍留距定位：%s',
    (platform) => {
      for (const top of [DOCK_TOP, null, 980]) {
        const frame = surfaceAnchorFrame(DISPLAY, platform, top);
        for (const height of [64, 140, 320]) {
          const bounds = desktopNoticeBounds(frame, { width: 444, height }, WORK_AREA, inset);
          expect(bottomOf(frame) - (bottomOf(bounds) - inset)).toBe(46);
          expect(bottomOf(bounds) - inset).toBe(
            bottomOf(frame) - CAPSULE_HIT_SIZE.height - 2 * SURFACE_BOTTOM_GAP,
          );
          expect(bounds.x + bounds.width / 2).toBe(756);
        }
      }
    },
  );

  it('内容增高只向上延伸，空间不足仍保持可见下缘而不翻到胶囊下方', () => {
    const frame = surfaceAnchorFrame(DISPLAY, 'darwin', DOCK_TOP);
    const short = desktopNoticeBounds(frame, { width: 444, height: 100 }, WORK_AREA, inset);
    const tall = desktopNoticeBounds(frame, { width: 444, height: 2000 }, WORK_AREA, inset);

    expect(bottomOf(tall)).toBe(bottomOf(short));
    expect(tall.y).toBeLessThan(short.y);
    expect(tall.height).toBe(2000);
  });

  it('负坐标副屏按自身逻辑底边计算，不使用主屏坐标', () => {
    const frame = surfaceAnchorFrame(SIDE_DOCK_DISPLAY, 'darwin', null);
    const bounds = desktopNoticeBounds(
      frame,
      { width: 444, height: 180 },
      SIDE_DOCK_DISPLAY.workArea,
      inset,
    );

    expect(bottomOf(bounds) - inset).toBe(1320 - 46);
    expect(bounds.x + bounds.width / 2).toBe(-960);
  });
});
