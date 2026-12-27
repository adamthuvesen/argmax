import type { ChangedFileSummary } from "../../shared/types.js";

import { buildFileTree, type TreeNode } from "./fileTree.js";

export function buildChangesTree(files: ChangedFileSummary[]): TreeNode[] {
  return buildFileTree(files.map((file) => ({ path: file.path }))).children;
}

export function changedPaths(roots: TreeNode[]): string[] {
  const paths: string[] = [];
  const visit = (node: TreeNode): void => {
    if (node.kind === "file") paths.push(node.path);
    else node.children.forEach(visit);
  };
  roots.forEach(visit);
  return paths;
}

export function summarizeChangedFiles(files: ChangedFileSummary[]): {
  additions: number;
  deletions: number;
} {
  return files.reduce(
    (totals, file) => ({
      additions: totals.additions + file.additions,
      deletions: totals.deletions + file.deletions,
    }),
    { additions: 0, deletions: 0 },
  );
}
