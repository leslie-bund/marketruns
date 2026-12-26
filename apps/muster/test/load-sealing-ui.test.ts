import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

describe("Second-Mile load sealing UI", () => {
  it("measures each received Cart before planning and seals with fresh private evidence", () => {
    const page = read("app/(operator)/loads/page.tsx");
    expect(page).toContain('useLiveResource("second-mile-carts"');
    expect(page).toContain('operatorPost("sortation-cart-measurement"');
    expect(page).toContain('operatorPost("second-mile-load-seal"');
    expect(page).toContain('selected?.status !== "building"');
    expect(page).toContain('name="actualWeightKg"');
    expect(page).toContain('name="actualVolumeCm3"');
    expect(page).toContain('capture="environment"');
    expect(page).toContain("operatorCapture(scope, file)");
    expect(page).toContain("measurementCapture?.status !== \"ready\"");
    expect(page).toContain("sealCapture?.status !== \"ready\"");
    expect(page).toContain("The edge derives actual totals from the member Cart measurements");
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
