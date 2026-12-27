import { describe, expect, it, vi } from "vitest";
import { buildFileTree, type TreeNode } from "./fileTree.js";

function paths(root: TreeNode): string[] {
  return root.children.flatMap((node) => [node.path, ...paths(node)]);
}

describe("buildFileTree", () => {
  it("reuses the directory of adjacent siblings without splitting every path", () => {
    const prefix = "packages/app/src/";
    const entries = Array.from({ length: 1000 }, (_, i) => ({
      path: prefix + String(i).padStart(4, "0") + ".ts",
    }));
    const split = vi.spyOn(String.prototype, "split");
    try {
      const tree = buildFileTree(entries);
      const pathSplits = split.mock.contexts.filter((value) => String(value).startsWith(prefix));
      expect(pathSplits.length).toBeLessThanOrEqual(1);
      expect(paths(tree).slice(3)).toEqual(entries.map((entry) => entry.path));
    } finally {
      split.mockRestore();
    }
  });

  it("revisits directories in unsorted change lists and sorts folders before files", () => {
    const entries = [
      "app/z.ts",
      "app/src/b.ts",
      "README",
      "lib/a.ts",
      "app/src/a.ts",
      "app/z.ts",
      "app/a.ts",
    ].map((path) => ({ path }));
    expect(paths(buildFileTree(entries))).toEqual([
      "app",
      "app/src",
      "app/src/a.ts",
      "app/src/b.ts",
      "app/a.ts",
      "app/z.ts",
      "lib",
      "lib/a.ts",
      "README",
    ]);
  });

  it("ignores empty slash segments and preserves literal path characters", () => {
    const entries = ["", "/", "//a///b///", "a/b", "/c\\d", "a/é.ts", "///"].map((path) => ({
      path,
    }));
    const tree = buildFileTree(entries);
    expect(tree.children.map(({ name, kind }) => [name, kind])).toEqual([
      ["a", "dir"],
      ["c\\d", "file"],
    ]);
    expect(tree.children[0]?.children.map(({ path, kind }) => [path, kind])).toEqual([
      ["a/b", "file"],
      ["a/é.ts", "file"],
    ]);
  });
});
