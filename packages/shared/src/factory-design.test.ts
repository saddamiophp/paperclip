import { describe, expect, it } from "vitest";
import {
  addFactoryDesignArtifactVersionSchema,
  createFactoryDesignArtifactSchema,
  factoryDesignArtifactIdentity,
  factoryDesignArtifactKey,
  formatFactoryApprovedDesignArtifacts,
  formatFactoryDesignPack,
  parseFactoryDesignArtifactReport,
} from "./factory-design.js";

const reqs = new Set(["REQ-001", "REQ-002"]);

describe("factory design", () => {
  it("numbers artifacts and normalizes titles", () => {
    expect(factoryDesignArtifactKey(7)).toBe("DES-007");
    expect(factoryDesignArtifactIdentity("  Invoice   List ")).toBe("invoice list");
  });

  it("accepts only http(s) artifact links", () => {
    const base = { title: "Login", url: "https://figma.com/file/1" };
    expect(createFactoryDesignArtifactSchema.parse(base)).toMatchObject({ kind: "mockup", requirementKeys: [], note: "" });
    expect(createFactoryDesignArtifactSchema.safeParse({ ...base, url: "javascript:alert(1)" }).success).toBe(false);
    expect(addFactoryDesignArtifactVersionSchema.safeParse({ url: "data:text/html,x" }).success).toBe(false);
    expect(createFactoryDesignArtifactSchema.safeParse({ ...base, requirementKeys: ["nope"] }).success).toBe(false);
  });

  it("parses new artifacts and versions from an agent report", () => {
    const markdown = [
      "Here are the designs.",
      "```json",
      JSON.stringify({ artifacts: [
        { title: "Invoice list", kind: "User Flow", url: "https://figma.com/a", requirementKeys: ["req-001", "REQ-999"], note: "first" },
        { artifact: "des-001", url: "https://figma.com/b", note: "v2" },
        { artifact: "DES-404", url: "https://figma.com/c" },
        { title: "Bad link", url: "javascript:alert(1)" },
        { url: "https://figma.com/no-title" },
      ] }),
      "```",
    ].join("\n");
    const { reports, warnings } = parseFactoryDesignArtifactReport(markdown, new Set(["DES-001"]), reqs);
    expect(reports).toEqual([
      { kind: "new", title: "Invoice list", artifactKind: "user_flow", description: "", requirementKeys: ["REQ-001"], url: "https://figma.com/a", note: "first" },
      { kind: "version", artifactKey: "DES-001", url: "https://figma.com/b", note: "v2" },
    ]);
    expect(warnings).toHaveLength(4);
  });

  it("rejects a report without an artifacts list", () => {
    expect(() => parseFactoryDesignArtifactReport("no json here", new Set(), reqs)).toThrow();
  });

  it("lists only approved versions for agents", () => {
    const artifacts = [
      {
        key: "DES-001", title: "Invoice list", kind: "mockup" as const, description: "Desktop", requirementKeys: ["REQ-001"], approvedVersion: 1,
        versions: [{ version: 1, url: "https://figma.com/a", note: "", createdAt: "2026-01-01" }, { version: 2, url: "https://figma.com/b", note: "draft", createdAt: "2026-01-02" }],
      },
      { key: "DES-002", title: "Draft only", kind: "wireframe" as const, description: "", requirementKeys: [], approvedVersion: 0, versions: [{ version: 1, url: "https://figma.com/c", note: "", createdAt: "2026-01-01" }] },
    ];
    const index = formatFactoryApprovedDesignArtifacts(artifacts);
    expect(index).toContain("https://figma.com/a");
    expect(index).not.toContain("https://figma.com/b");
    expect(index).not.toContain("DES-002");
    const pack = formatFactoryDesignPack({ projectName: "Acme", generatedAt: "2026-02-01", brief: { body: "new", version: 2, approvedVersion: 1, approvedBody: "approved text" }, artifacts });
    expect(pack).toContain("approved text");
    expect(pack).toContain("Acme");
  });
});
