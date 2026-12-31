import { describe, expect, it } from "vitest";
import { createProjectWorkspaceSchema, updateProjectWorkspaceSchema } from "./project.js";

describe("project workspace repository URL", () => {
  it.each([
    "https://github.com/acme",
    "https://github.com/acme/",
    "https://www.github.com/acme",
    "https://github.com",
    "https://github.com/acme/app/tree/main",
  ])("rejects %s, which is not a GitHub repository", (repoUrl) => {
    for (const schema of [createProjectWorkspaceSchema, updateProjectWorkspaceSchema]) {
      const result = schema.safeParse({ repoUrl });
      expect(result.success).toBe(false);
      if (!result.success) expect(result.error.issues[0]?.path).toEqual(["repoUrl"]);
    }
  });

  it.each([
    "https://github.com/acme/app",
    "https://github.com/acme/app.git",
    "https://github.com/acme/app/",
    "ssh://git@github.com/acme/app.git",
    "https://gitlab.com/group/subgroup/app",
    "https://git.example.test/app.git",
  ])("accepts %s", (repoUrl) => {
    expect(createProjectWorkspaceSchema.safeParse({ repoUrl }).success).toBe(true);
  });

  it("still lets an update clear the repository", () => {
    expect(updateProjectWorkspaceSchema.safeParse({ repoUrl: null }).success).toBe(true);
  });
});
