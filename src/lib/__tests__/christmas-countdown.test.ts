import { describe, expect, it } from "vitest";
import { isCustomerFacingRoute } from "../christmas-countdown";

describe("isCustomerFacingRoute", () => {
  it("themes ordinary customer pages", () => {
    for (const p of ["/", "/menu", "/games/flipit", "/wifiness"]) {
      expect(isCustomerFacingRoute(p)).toBe(true);
    }
  });
  it("keeps staff tools and the guest Wi-Fi login plain", () => {
    for (const p of ["/admin", "/admin/x", "/manager", "/manager/y", "/wifi", "/wifi/"]) {
      expect(isCustomerFacingRoute(p)).toBe(false);
    }
  });
});
