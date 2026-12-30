import { describe, expect, it } from "vitest";
import { countLines, layoutTree, type TreeNode } from "../../src/renderer/session-tree";
import { flattenTree, nodesFromEntries, readTree, unflattenTree } from "../../src/shared/tree-flat";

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

/** 한 분기로 n개 이어진 대화 (사용자·답이 번갈아) */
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

/** get_entries가 없는 옛 Pi: get_tree만 답한다 */
const oldPi = (data: unknown) => async (command: Record<string, unknown>) =>
  command.type === "get_tree"
    ? { type: "response", success: true, data }
    : { type: "response", success: false, error: `Unknown command: ${String(command.type)}` };

describe("세션 트리를 화면으로 넘기기 (이슈 #262, #280)", () => {
  it("get_entries로 읽어, Pi가 get_tree에 답하지 못하는 아주 긴 세션(20,000개)도 그린다", async () => {
    const entries = Array.from({ length: 20_000 }, (_, i) => ({
      type: "message",
      id: `e${i}`,
      parentId: i === 0 ? null : `e${i - 1}`,
      timestamp: new Date(i * 1000).toISOString(),
      message: i % 2 === 0 ? { role: "user", content: `질문 ${i}` } : { role: "assistant", content: [{ type: "text", text: `답 ${i}` }] },
    }));
    const response = await readTree(async (command) =>
      command.type === "get_entries"
        ? { type: "response", command: "get_entries", success: true, data: { entries, leafId: "e19999" } }
        : { type: "response", command: "get_tree", success: false, error: "Maximum call stack size exceeded" },
    );
    expect(response.success).toBe(true);
    const data = response.data as unknown as { nodes: ReturnType<typeof flattenTree>; leafId: string };
    expect(nestingDepth(data)).toBeLessThan(20);
    const tree = unflattenTree<TreeNode>(data.nodes);
    expect(countLines(tree)).toBe(1);
    const rows = layoutTree(tree, data.leafId);
    expect(rows).toHaveLength(20_000);
    expect(rows.at(-1)).toMatchObject({ id: "e19999", isLeaf: true, active: true });
  });

  it("항목 목록에서 분기와 라벨을 읽는다 (마지막 라벨이 이기고, 빈 라벨은 지운 것)", () => {
    const nodes = nodesFromEntries([
      { type: "message", id: "a", parentId: null },
      { type: "message", id: "b", parentId: "a" },
      { type: "message", id: "c", parentId: "a" },
      { type: "label", id: "l1", parentId: "c", targetId: "a", label: "처음" },
      { type: "label", id: "l2", parentId: "l1", targetId: "a", label: "시작" },
      { type: "label", id: "l3", parentId: "l2", targetId: "b", label: "지울 것" },
      { type: "label", id: "l4", parentId: "l3", targetId: "b" },
    ]);
    const tree = unflattenTree<TreeNode>(nodes);
    expect(tree).toHaveLength(1);
    expect(tree[0]).toMatchObject({ label: "시작", children: [{ entry: { id: "b" } }, { entry: { id: "c" } }] });
    expect(tree[0]!.children[0]!.label).toBeUndefined();
    expect(nodesFromEntries(undefined)).toEqual([]);
  });

  it("get_entries가 없는 옛 Pi에서는 get_tree(3,000단계)를 얕게 펴서 넘기고, 화면에서 다시 엮어 그대로 그린다", async () => {
    const tree = chain(3000);
    // Electron contextBridge는 1,000단계보다 깊은 객체를 넘기지 못한다
    expect(nestingDepth(tree)).toBeGreaterThan(1000);
    const response = await readTree(oldPi({ tree, leafId: "e2999" }));
    expect(nestingDepth(response)).toBeLessThan(20);
    const data = response.data as { nodes: ReturnType<typeof flattenTree>; leafId: string; tree?: unknown };
    expect(data.tree).toBeUndefined();
    expect(data.leafId).toBe("e2999");
    const rows = layoutTree(unflattenTree<TreeNode>(data.nodes), data.leafId);
    expect(rows).toHaveLength(3000);
    expect(rows.every((r) => r.depth === 0 && r.active)).toBe(true);
    expect(rows.at(-1)).toMatchObject({ id: "e2999", isLeaf: true });
  });

  it("분기와 라벨, 루트 여럿을 그대로 되돌리고, 실패한 응답은 그대로 돌려준다", async () => {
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
    const failed = { type: "response", success: false, error: "실패" };
    expect(await readTree(async () => failed)).toBe(failed);
    expect(flattenTree(undefined)).toEqual([]);
  });
});
