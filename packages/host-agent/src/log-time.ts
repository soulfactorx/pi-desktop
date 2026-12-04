/**
 * 기록 파일의 시각: PC의 시간대로 적고 끝에 UTC와의 차이를 붙인다 (예: 2026-12-04 09:12:33.123 +09:00).
 * toISOString()은 UTC라 PC 시계와 9시간쯤 어긋나 보였다.
 */
export function logTime(date: Date = new Date()): string {
  const pad = (n: number, w = 2) => String(Math.trunc(Math.abs(n))).padStart(w, "0");
  const offset = -date.getTimezoneOffset();
  const sign = offset >= 0 ? "+" : "-";
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ` +
    `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.${pad(date.getMilliseconds(), 3)} ` +
    `${sign}${pad(offset / 60)}:${pad(offset % 60)}`
  );
}
