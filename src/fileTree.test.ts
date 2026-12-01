import { describe, expect, it } from "vitest";
import { buildFileTree } from "./fileTree";

describe("buildFileTree", () => {
  it("groups nested paths, compacts single-child folders, and sorts folders before files", () => {
    const tree = buildFileTree([
      { path: "README.md" },
      { path: "src/components/ui/Button.tsx" },
      { path: "src/components/ui/Input.tsx" },
      { path: "a/solo/deep/item.ts" },
      { path: "CHANGELOG.md" },
    ]);

    expect(tree).toEqual([
      {
        kind: "folder",
        name: "a/solo/deep",
        path: "a/solo/deep",
        children: [
          {
            kind: "file",
            name: "item.ts",
            path: "a/solo/deep/item.ts",
            entry: { path: "a/solo/deep/item.ts" },
          },
        ],
      },
      {
        kind: "folder",
        name: "src/components/ui",
        path: "src/components/ui",
        children: [
          {
            kind: "file",
            name: "Button.tsx",
            path: "src/components/ui/Button.tsx",
            entry: { path: "src/components/ui/Button.tsx" },
          },
          {
            kind: "file",
            name: "Input.tsx",
            path: "src/components/ui/Input.tsx",
            entry: { path: "src/components/ui/Input.tsx" },
          },
        ],
      },
      {
        kind: "file",
        name: "CHANGELOG.md",
        path: "CHANGELOG.md",
        entry: { path: "CHANGELOG.md" },
      },
      {
        kind: "file",
        name: "README.md",
        path: "README.md",
        entry: { path: "README.md" },
      },
    ]);
  });

  it("does not compact a folder that directly contains both a file and a subfolder", () => {
    const tree = buildFileTree([
      { path: "src/index.ts" },
      { path: "src/utils/path.ts" },
    ]);

    expect(tree).toEqual([
      {
        kind: "folder",
        name: "src",
        path: "src",
        children: [
          {
            kind: "folder",
            name: "utils",
            path: "src/utils",
            children: [
              {
                kind: "file",
                name: "path.ts",
                path: "src/utils/path.ts",
                entry: { path: "src/utils/path.ts" },
              },
            ],
          },
          {
            kind: "file",
            name: "index.ts",
            path: "src/index.ts",
            entry: { path: "src/index.ts" },
          },
        ],
      },
    ]);
  });
});
