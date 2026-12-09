/**
 * Pi get_tree의 결과(중첩 트리)를 평평한 목록으로 바꾸고 되돌린다 (이슈 #262).
 *
 * 한 분기로 길게 이어진 세션은 항목 하나가 트리 한 단계라, 대화가 길면 1,000단계가 넘는다.
 * Electron contextBridge는 1,000단계보다 깊은 객체를 넘기지 못해("recursion depth exceeded") 트리가 열리지 않았다.
 * 그래서 메인 프로세스가 화면에 넘기기 전에 평평하게 펴고, 화면에서 다시 엮는다. 둘 다 재귀 없이 돈다.
 */

export interface FlatTreeNode {
  entry: Record<string, unknown>;
  label?: string;
  /** 트리에서의 부모 항목 id (루트면 null) */
  parent: string | null;
}

interface NestedNode {
  entry: Record<string, unknown>;
  children?: NestedNode[];
  label?: string;
}

/** 중첩 트리 → 평평한 목록 (부모가 먼저, 형제 순서는 그대로) */
export function flattenTree(tree: unknown): FlatTreeNode[] {
  if (!Array.isArray(tree)) return [];
  const out: FlatTreeNode[] = [];
  const stack: Array<{ node: NestedNode; parent: string | null }> = [];
  for (let i = tree.length - 1; i >= 0; i--) stack.push({ node: tree[i] as NestedNode, parent: null });
  while (stack.length > 0) {
    const { node, parent } = stack.pop()!;
    if (!node || typeof node !== "object" || !node.entry) continue;
    const flat: FlatTreeNode = { entry: node.entry, parent };
    if (typeof node.label === "string") flat.label = node.label;
    out.push(flat);
    const id = typeof node.entry.id === "string" ? node.entry.id : null;
    const children = Array.isArray(node.children) ? node.children : [];
    for (let i = children.length - 1; i >= 0; i--) stack.push({ node: children[i]!, parent: id });
  }
  return out;
}

/** 평평한 목록 → 중첩 트리. 부모를 찾지 못한 항목은 루트로 둔다 */
export function unflattenTree<T extends { entry: Record<string, unknown>; children: T[]; label?: string }>(nodes: FlatTreeNode[]): T[] {
  const byId = new Map<string, T>();
  const built = nodes.map((n) => {
    const node = { entry: n.entry, children: [] as T[], ...(n.label !== undefined ? { label: n.label } : {}) } as T;
    if (typeof n.entry.id === "string") byId.set(n.entry.id, node);
    return node;
  });
  const roots: T[] = [];
  nodes.forEach((n, i) => {
    const parent = n.parent ? byId.get(n.parent) : undefined;
    if (parent && parent !== built[i]) parent.children.push(built[i]!);
    else roots.push(built[i]!);
  });
  return roots;
}

/** get_tree 응답의 data.tree를 data.nodes(평평한 목록)로 바꾼다. 다른 응답은 그대로 */
export function flattenTreeResponse<R>(command: Record<string, unknown>, response: R): R {
  if (command.type !== "get_tree" || !response || typeof response !== "object") return response;
  const data = (response as { data?: unknown }).data;
  if (!data || typeof data !== "object" || !("tree" in data)) return response;
  const { tree, ...rest } = data as { tree: unknown } & Record<string, unknown>;
  return { ...response, data: { ...rest, nodes: flattenTree(tree) } };
}
