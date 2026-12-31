import { describe, expect, it } from "vitest";
import { normalizeRepository } from "./FactoryWorkspaceSetup";

describe("normalizeRepository", () => {
  it.each(["https://github.com/acme", "https://github.com/acme/"])("rejects the profile address %s", (value) => {
    expect(normalizeRepository(value)).toHaveProperty("error");
  });

  it.each([
    ["acme/app", "https://github.com/acme/app"],
    ["https://github.com/acme/app/", "https://github.com/acme/app"],
    ["https://gitlab.com/group/app", "https://gitlab.com/group/app"],
  ])("accepts %s", (value, url) => {
    expect(normalizeRepository(value)).toEqual({ url });
  });
});
