import { describe, expect, it } from "vitest";
import { formatGhanaCedis, isTableTier } from "../lib/ticket-tiers";
import { isVipTableTier, sharedVipTableDescription, vipTableAdmissions, vipTableDescription, vipTableName } from "../lib/vip-table-presentation";

describe("VIP table presentation", () => {
  it("only gives VIP display treatment to an existing VIP table", () => {
    const generic = { name: "Table for 5", roomBadge: null, admissionsPerUnit: 5 } as const;
    const solo = { name: "VIP admission", roomBadge: "VIP", admissionsPerUnit: 1 } as const;
    expect(isTableTier(generic)).toBe(true);
    expect(isVipTableTier(generic)).toBe(false);
    expect(isVipTableTier(solo)).toBe(false);
    expect(isVipTableTier({ ...solo, name: "VIP table" })).toBe(true);
    expect(isVipTableTier({ ...solo, name: "Loft booth", admissionsPerUnit: 5 })).toBe(true);
  });

  it("formats configured values without deriving them from the name or description", () => {
    expect(vipTableName).toBe("VIP table");
    expect(vipTableAdmissions(11)).toBe("11 admissions");
    expect(vipTableAdmissions(1)).toBe("1 admission");
    expect(formatGhanaCedis(825025)).toBe("GH₵8,250.25");
  });

  it("drops only standalone minimum-spend and admission boilerplate", () => {
    expect(vipTableDescription("Minimum spend. Admits 3")).toBe("");
    expect(vipTableDescription("Minimum Spend, Admits 3")).toBe("");
    expect(vipTableDescription("Minimum Spend, Admits 7. Reserved terrace seating.")).toBe("Reserved terrace seating.");
    expect(vipTableDescription("Minimum Spend, Admits 3 before midnight.")).toBe("Minimum Spend, Admits 3 before midnight.");
    expect(vipTableDescription("MINIMUM SPEND\nAdmits 7.")).toBe("");
    expect(vipTableDescription("Minimum spend. Admits 3. Includes a house bottle.")).toBe("Includes a house bottle.");
    expect(vipTableDescription("Terrace seating.\nMinimum spend.\nAdmits 9\nUse the side entrance.")).toBe("Terrace seating.\nUse the side entrance.");
    expect(vipTableDescription("Admits 3 before midnight. Minimum spend excludes the service fee.")).toBe("Admits 3 before midnight. Minimum spend excludes the service fee.");
    expect(vipTableDescription("Ask the host about the minimum spend. Balcony access included.")).toBe("Ask the host about the minimum spend. Balcony access included.");
  });

  it("only moves clean descriptions that apply to every table into the shared disclosure", () => {
    const first = { description: "Minimum spend. Admits 3. House bottle." };
    const second = { description: "Admits 7. House bottle." };
    expect(sharedVipTableDescription([first, second])).toBe("House bottle.");
    expect(sharedVipTableDescription([first, second, { description: "Admits 5" }])).toBe("");
    expect(sharedVipTableDescription([first])).toBe("");
  });
});
