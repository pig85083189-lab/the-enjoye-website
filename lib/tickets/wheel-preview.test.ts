import { describe, expect, it } from "vitest";
import {
  nextWheelRotation,
  pickWheelTrialIndex,
  wheelSegmentIcon,
} from "./wheel-preview";

describe("wheel preview trial logic", () => {
  it("picks by prize pool weights, zero weights never win", () => {
    expect(pickWheelTrialIndex([60, 30, 10], 0)).toBe(0);
    expect(pickWheelTrialIndex([60, 30, 10], 0.59)).toBe(0);
    expect(pickWheelTrialIndex([60, 30, 10], 0.6)).toBe(1);
    expect(pickWheelTrialIndex([60, 30, 10], 0.99)).toBe(2);
    expect(pickWheelTrialIndex([0, 5, 0], 0)).toBe(1);
    expect(pickWheelTrialIndex([0, 5, 0], 0.999)).toBe(1);
  });

  it("falls back to equal odds when weights are unusable", () => {
    expect(pickWheelTrialIndex([], 0.5)).toBe(0);
    expect(pickWheelTrialIndex([0, 0, 0, 0], 0.8)).toBe(3);
    expect(pickWheelTrialIndex([Number.NaN, -1], 0.1)).toBe(0);
  });

  it("stops the winning segment center exactly under the top pointer", () => {
    for (const count of [1, 2, 4, 8, 12, 24]) {
      const segment = 360 / count;
      for (let win = 0; win < count; win += 1) {
        const rotation = nextWheelRotation(1234.5, win, count);
        expect(rotation).toBeGreaterThan(1234.5 + 6 * 360 - 360);
        const stoppedCenter =
          (((win * segment + segment / 2 + rotation) % 360) + 360) % 360;
        expect(stoppedCenter).toBeCloseTo(0, 6);
      }
    }
  });

  it("keeps spinning forward from the previous stop", () => {
    const first = nextWheelRotation(0, 3, 8);
    const second = nextWheelRotation(first, 3, 8);
    expect(second - first).toBe(6 * 360);
  });

  it("segment icons are stable per prize index", () => {
    expect(wheelSegmentIcon(0)).toBe(wheelSegmentIcon(8));
    expect(wheelSegmentIcon(1)).not.toBe(wheelSegmentIcon(2));
  });
});
