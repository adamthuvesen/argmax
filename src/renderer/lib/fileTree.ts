import type { WorkspaceFileEntry } from "../../shared/types.js";

export type TreeNode = {
  name: string;
  path: string;
  kind: "dir" | "file";
  children: TreeNode[];
};

/**
 * Build a directory tree from a flat list of `path/to/file`-shaped entries.
 *
 * Per-cursor `Map<segment, TreeNode>` index keeps the inner lookup O(1).
 * The prior `cursor.children.find(...)` shape was O(n²) on wide directories.
 */
export function buildFileTree(entries: WorkspaceFileEntry[]): TreeNode {
  const root: TreeNode = { name: "", path: "", kind: "dir", children: [] };
  // Only parents need a lookup index. Most nodes are leaves.
  const indexes = new Map<TreeNode, Map<string, TreeNode>>();
  function child(parent: TreeNode, name: string, kind: TreeNode["kind"]): TreeNode {
    let index = indexes.get(parent);
    if (!index) {
      index = new Map();
      indexes.set(parent, index);
    }
    let node = index.get(name);
    if (!node) {
      node = { name, path: parent.path ? `${parent.path}/${name}` : name, kind, children: [] };
      parent.children.push(node);
      index.set(name, node);
    }
    return node;
  }

  // The workspace listing is sorted, so siblings usually arrive together.
  // A changed-files list can be unordered. Resolve every new prefix through
  // the indexes so returning to a directory still finds the same nodes.
  let directory = "";
  let parent = root;
  for (const { path } of entries) {
    // As with empty segments inside the path, ignore trailing slashes.
    let end = path.length;
    while (end > 0 && path[end - 1] === "/") end--;
    if (!end) continue;
    const start = path.lastIndexOf("/", end - 1) + 1;
    const prefix = path.slice(0, start);
    if (prefix !== directory) {
      parent = root;
      for (const segment of prefix.split("/")) {
        if (segment) parent = child(parent, segment, "dir");
      }
      directory = prefix;
    }
    child(parent, path.slice(start, end), "file");
  }
  sortTree(root);
  return root;
}

function sortTree(node: TreeNode): void {
  node.children.sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === "dir" ? -1 : 1;
    return a.name.localeCompare(b.name);
  });
  for (const child of node.children) {
    if (child.kind === "dir") sortTree(child);
  }
}
