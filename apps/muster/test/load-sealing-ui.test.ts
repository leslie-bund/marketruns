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
    expect(page).toContain('subjectKind="cart"');
    expect(page).toContain('subjectKind="load"');
    expect(page).toContain("LinkedCaptureField");
    expect(page).not.toContain('type="file"');
    const capture = read("components/linked-capture.tsx");
    expect(capture).toContain('operatorPost("linked-capture-create"');
    expect(capture).toContain("linked-capture-status?captureId=");
    expect(capture).toContain("Desktop uploads are not accepted");
    expect(capture).not.toContain('type="file"');
    expect(page).toContain("measurementCapture?.status !== \"ready\"");
    expect(page).toContain("sealCapture?.status !== \"ready\"");
    expect(page).toContain("The edge derives actual totals from the member Cart measurements");
    expect(page).not.toContain("measuredBy:");
    expect(page).not.toContain("sealedAt:");
  });

  it("uses the fixed whole-trip payable for same-day payment without buyer repricing controls", () => {
    const page = read("app/(operator)/loads/page.tsx");
    expect(page).toContain("fixed whole-trip payable enters same-day Dispatch");
    expect(page).toContain("without changing the buyer quote or accepted Runner payable");
    expect(page).not.toContain("/dispatches");
    expect(page).not.toContain("top-up");
    expect(read("components/operator-shell.tsx")).toContain('href: "/loads"');
  });
});
