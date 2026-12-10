/** 이 파일이 쓰는 모델 필드 (use-agent-session ModelRef의 일부. 테스트가 화면 코드를 끌고 오지 않게 따로 둔다) */
interface ModelRef {
  provider: string;
  id: string;
  name?: string;
  label?: string;
  rank?: number;
}

/**
 * 모델 고르기 목록 (Pi Desktop model-picker.ts와 같은 규칙, Pi 1.9.0+).
 * 프로바이더는 받은 순서대로 묶고, 그 안에서는 rank 순(작을수록 앞, 같으면 받은 순서)으로 둔다.
 * Pi /model과 같아 llama.cpp의 캐시 사본·초안 모델이 프리셋 뒤로 간다.
 */
export function orderModels<T extends ModelRef>(models: readonly T[]): T[] {
  const groups = new Map<string, T[]>();
  for (const m of models) groups.set(m.provider, [...(groups.get(m.provider) ?? []), m]);
  // sort는 안정 정렬이라 rank가 같으면 받은 순서를 지킨다
  return [...groups.values()].flatMap((list) => [...list].sort((a, b) => (a.rank ?? 0) - (b.rank ?? 0)));
}

/** 목록에 보일 글: "프로바이더/이름 · 라벨" */
export function modelOptionText(m: ModelRef): string {
  return `${m.provider}/${m.name ?? m.id}${m.label ? ` · ${m.label}` : ""}`;
}
