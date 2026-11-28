import { describe, expect, it } from "vitest";

import { safeErrorSummary } from "@/lib/safe-error";

describe("safeErrorSummary", () => {
  it("keeps the error name and SQLSTATE, never the message (which echoes bound query parameters)", () => {
    const e = Object.assign(new Error('Failed query: insert into orders (email) values ($1)\nparams: asha@example.com'), {
      name: "DrizzleQueryError",
      cause: Object.assign(new Error("duplicate key"), { code: "23505" }),
    });
    expect(safeErrorSummary(e)).toBe("DrizzleQueryError 23505");
    expect(safeErrorSummary(e)).not.toContain("asha");
  });

  it("reads a code set on the error itself, and falls back to the name", () => {
    expect(safeErrorSummary(Object.assign(new Error("x"), { code: "ECONNRESET" }))).toBe("Error ECONNRESET");
    expect(safeErrorSummary(new TypeError("secret 9876543210"))).toBe("TypeError");
  });

  it("does not stringify non-errors", () => {
    expect(safeErrorSummary({ email: "a@b.co" })).toBe("unknown");
    expect(safeErrorSummary("a@b.co")).toBe("unknown");
    expect(safeErrorSummary(undefined)).toBe("unknown");
  });
});
