export type FileTreeNode<T> =
  | {
      kind: "folder";
      name: string;
      path: string;
      children: FileTreeNode<T>[];
    }
  | {
      kind: "file";
      name: string;
      path: string;
      entry: T;
    };

interface MutableFolder<T> {
  name: string;
  path: string;
  folders: Map<string, MutableFolder<T>>;
  files: { name: string; path: string; entry: T }[];
}

function finalizeNode<T>(folder: MutableFolder<T>): FileTreeNode<T> {
  // Compact single-child directory chains (e.g. src/components/ui).
  let current = folder;
  let compactedName = current.name;
  while (current.files.length === 0 && current.folders.size === 1) {
    const [onlyChild] = current.folders.values();
    compactedName = `${compactedName}/${onlyChild.name}`;
    current = onlyChild;
  }

  const folderChildren = [...current.folders.values()]
    .map(finalizeNode)
    .sort((a, b) => a.name.localeCompare(b.name));
  const fileChildren: FileTreeNode<T>[] = [...current.files]
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((file) => ({
      kind: "file",
      name: file.name,
      path: file.path,
      entry: file.entry,
    }));

  return {
    kind: "folder",
    name: compactedName,
    path: current.path,
    children: [...folderChildren, ...fileChildren],
  };
}

/**
 * Builds a sorted, single-child-compacted folder/file tree from repository-relative paths.
 */
export function buildFileTree<T extends { path: string }>(
  entries: T[],
): FileTreeNode<T>[] {
  const root: MutableFolder<T> = {
    name: "",
    path: "",
    folders: new Map(),
    files: [],
  };

  for (const entry of entries) {
    const normalized = entry.path.replace(/\\/g, "/").replace(/^\/+/, "");
    const parts = normalized.split("/").filter(Boolean);
    if (parts.length === 0) continue;

    let cursor = root;
    for (let i = 0; i < parts.length - 1; i++) {
      const segment = parts[i];
      const nextPath = cursor.path ? `${cursor.path}/${segment}` : segment;
      let next = cursor.folders.get(segment);
      if (!next) {
        next = {
          name: segment,
          path: nextPath,
          folders: new Map(),
          files: [],
        };
        cursor.folders.set(segment, next);
      }
      cursor = next;
    }

    const fileName = parts[parts.length - 1];
    cursor.files.push({
      name: fileName,
      path: entry.path,
      entry,
    });
  }

  const topFolders = [...root.folders.values()]
    .map(finalizeNode)
    .sort((a, b) => a.name.localeCompare(b.name));
  const topFiles: FileTreeNode<T>[] = [...root.files]
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((file) => ({
      kind: "file",
      name: file.name,
      path: file.path,
      entry: file.entry,
    }));

  return [...topFolders, ...topFiles];
}
