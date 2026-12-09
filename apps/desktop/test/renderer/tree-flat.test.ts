import { describe, expect, it } from "vitest";
import { layoutTree, type TreeNode } from "../../src/renderer/session-tree";
import { flattenTree, flattenTreeResponse, unflattenTree } from "../../src/shared/tree-flat";

/** 객체가 몇 단계로 중첩되어 있는지 (재귀 없이) */
function nestingDepth(value: unknown): number {
  let max = 0;
  const stack: Array<{ v: unknown; d: number }> = [{ v: value, d: 0 }];
  while (stack.length > 0) {
    const { v, d } = stack.pop()!;
    if (!v || typeof v !== "object") continue;
    max = Math.max(max, d);
    for (const child of Object.values(v)) stack.push({ v: child, d: d + 1 });
  }
  return max;
}

/** 한 갈래로 n개 이어진 대화 (사용자·답이 번갈아) */
function chain(n: number): TreeNode[] {
  let child: TreeNode | undefined;
  for (let i = n - 1; i >= 0; i--) {
    const role = i % 2 === 0 ? "user" : "assistant";
    const content = role === "user" ? `질문 ${i}` : [{ type: "text", text: `답 ${i}` }];
    child = {
      entry: { id: `e${i}`, parentId: i === 0 ? null : `e${i - 1}`, type: "message", timestamp: new Date(i * 1000).toISOString(), message: { role, content } },
      children: child ? [child] : [],
    };
  }
  return child ? [child] : [];
}

describe("세션 트리를 화면으로 넘기기 (이슈 #262)", () => {
  it("긴 세션(3,000개)의 트리를 얕게 펴서 넘기고, 화면에서 다시 엮어 그대로 그린다", () => {
    const tree = chain(3000);
    // Electron contextBridge는 1,000단계보다 깊은 객체를 넘기지 못한다
    expect(nestingDepth(tree)).toBeGreaterThan(1000);
    const response = flattenTreeResponse({ type: "get_tree" }, { type: "response", success: true, data: { tree, leafId: "e2999" } });
    expect(nestingDepth(response)).toBeLessThan(20);
    const data = response.data as { nodes: ReturnType<typeof flattenTree>; leafId: string; tree?: unknown };
    expect(data.tree).toBeUndefined();
    expect(data.leafId).toBe("e2999");
    const rows = layoutTree(unflattenTree<TreeNode>(data.nodes), data.leafId);
    expect(rows).toHaveLength(3000);
    expect(rows.every((r) => r.depth === 0 && r.active)).toBe(true);
    expect(rows.at(-1)).toMatchObject({ id: "e2999", isLeaf: true });
  });

  it("분기와 라벨, 루트 여럿을 그대로 되돌리고, 다른 명령의 응답은 건드리지 않는다", () => {
    const tree = [
      {
        entry: { id: "a" },
        label: "시작",
        children: [
          { entry: { id: "b" }, children: [] },
          { entry: { id: "c" }, children: [{ entry: { id: "d" }, children: [] }] },
        ],
      },
      { entry: { id: "z" }, children: [] },
    ];
    const flat = flattenTree(tree);
    expect(flat.map((n) => [n.entry.id, n.parent])).toEqual([
      ["a", null],
      ["b", "a"],
      ["c", "a"],
      ["d", "c"],
      ["z", null],
    ]);
    expect(unflattenTree(flat)).toEqual(tree);
    const other = { type: "response", data: { tree: tree } };
    expect(flattenTreeResponse({ type: "get_state" }, other)).toBe(other);
    expect(flattenTree(undefined)).toEqual([]);
  });
});
