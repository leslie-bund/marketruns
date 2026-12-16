import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

describe("Second-Mile load sealing UI", () => {
  it("requires a building load, actual measurements, and fresh private evidence", () => {
    const page = read("app/(operator)/loads/page.tsx");
    expect(page).toContain('operatorPost("second-mile-load-seal"');
    expect(page).toContain('selected?.status !== "building"');
    expect(page).toContain('name="actualWeightKg"');
    expect(page).toContain('name="actualVolumeCm3"');
    expect(page).toContain('capture="environment"');
    expect(page).toContain("operatorCapture(scope, file)");
    expect(page).toContain("capture?.status !== \"ready\"");
    expect(page).not.toContain("measuredBy:");
    expect(page).not.toContain("sealedAt:");
  });

  it("hands actuals to manual finance without Dispatch or buyer repricing controls", () => {
    const page = read("app/(operator)/loads/page.tsx");
    expect(page).toContain("Ops → Logistics → Manual finance");
    expect(page).toContain("No automatic Dispatch or buyer reprice");
    expect(page).not.toContain("/dispatches");
    expect(page).not.toContain("top-up");
    expect(read("components/operator-shell.tsx")).toContain('href: "/loads"');
  });
});
