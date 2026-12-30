/**
 * Pi get_tree의 결과(중첩 트리)를 평평한 목록으로 바꾸고 되돌린다 (이슈 #262).
 *
 * 한 분기로 길게 이어진 세션은 항목 하나가 트리 한 단계라, 대화가 길면 1,000단계가 넘는다.
 * Electron contextBridge는 1,000단계보다 깊은 객체를 넘기지 못해("recursion depth exceeded") 트리가 열리지 않았다.
 * 그래서 메인 프로세스가 화면에 넘기기 전에 평평하게 펴고, 화면에서 다시 엮는다. 둘 다 재귀 없이 돈다.
 *
 * 항목이 3,000개쯤 되면 Pi가 get_tree의 응답을 만들다 스택이 넘친다("Maximum call stack size exceeded", 이슈 #280).
 * 그래서 트리는 처음부터 평평한 get_entries로 읽고(`readTree`), get_entries가 없는 옛 Pi에서만 get_tree를 쓴다.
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

/** get_entries의 항목 목록 → 평평한 트리 목록. 라벨은 label 항목에서 모은다 (마지막 것이 이기고, 빈 라벨은 지운 것) */
export function nodesFromEntries(entries: unknown): FlatTreeNode[] {
  if (!Array.isArray(entries)) return [];
  const list = (entries as Array<Record<string, unknown>>).filter((e) => e && typeof e === "object");
  const labels = new Map<unknown, string>();
  for (const entry of list) {
    if (entry.type !== "label") continue;
    if (typeof entry.label === "string" && entry.label) labels.set(entry.targetId, entry.label);
    else labels.delete(entry.targetId);
  }
  return list.map((entry) => {
    const node: FlatTreeNode = { entry, parent: typeof entry.parentId === "string" ? entry.parentId : null };
    const label = labels.get(entry.id);
    if (label !== undefined) node.label = label;
    return node;
  });
}

interface CommandResponse {
  success?: unknown;
  data?: unknown;
}

/** 세션 트리를 읽어 data.nodes(평평한 목록)와 data.leafId로 돌려준다. send는 Pi RPC 명령을 보내는 함수 */
export async function readTree<R extends CommandResponse>(send: (command: Record<string, unknown>) => Promise<R>): Promise<R> {
  const entries = await send({ type: "get_entries" });
  if (entries.success === true) {
    const data = (entries.data ?? {}) as { entries?: unknown; leafId?: unknown };
    return { ...entries, command: "get_tree", data: { nodes: nodesFromEntries(data.entries), leafId: data.leafId } };
  }
  // get_entries가 없는 옛 Pi
  const response = await send({ type: "get_tree" });
  const data = response.data as ({ tree?: unknown } & Record<string, unknown>) | undefined;
  if (!data || typeof data !== "object" || !("tree" in data)) return response;
  const { tree, ...rest } = data;
  return { ...response, data: { ...rest, nodes: flattenTree(tree) } };
}
