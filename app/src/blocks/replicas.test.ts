import { describe, expect, it } from "vitest";
import type { Cfg } from "../types";
import { BLOCK_MAP, blockCost, clampCfg, defaultCfg, modelOf } from ".";

const db = BLOCK_MAP.database;
const one: Cfg = { ...defaultCfg(db), readReplicas: 0 };

describe("database read replicas", () => {
  it("can be 0, which is one node that is billed once", () => {
    expect(clampCfg(db, one).readReplicas).toBe(0);
    expect(modelOf("database", one).instances).toBe(1);
    expect(modelOf("database", { ...one, readReplicas: 1 }).instances).toBe(2);
    expect(blockCost("database", { ...one, readReplicas: 1 })).toBeCloseTo(2 * blockCost("database", one), 6);
  });

  it("adds no read capacity at 0, and cannot go below it", () => {
    expect(modelOf("database", one).readCapacity).toBe(one.capacity);
    expect(clampCfg(db, { ...one, readReplicas: -3 }).readReplicas).toBe(0);
  });

  it("leaves blocks that count themselves at 1 or more", () => {
    expect(clampCfg(BLOCK_MAP.server, { replicas: 0 }).replicas).toBe(1);
    expect(clampCfg(BLOCK_MAP.cache, { replicas: 0 }).replicas).toBe(1);
  });
});
