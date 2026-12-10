export const SESSION_SECTIONS = [
  'overview', 'posture', 'corrections', 'adaptive', 'stability', 'technical',
] as const;

export interface ChartPoint {
  x: number;
  y: number;
  detail?: string;
}

/** Keep original points, endpoints and each bucket's extrema; never average peaks away. */
export function preserveExtrema(points: readonly ChartPoint[], limit = 160): ChartPoint[] {
  if (points.length <= limit) return [...points];
  const bucketCount = Math.max(1, Math.floor((limit - 2) / 4));
  const bucketSize = Math.ceil((points.length - 2) / bucketCount);
  const indices = new Set<number>([0, points.length - 1]);
  for (let start = 1; start < points.length - 1; start += bucketSize) {
    const end = Math.min(points.length - 1, start + bucketSize);
    let minimum = start;
    let maximum = start;
    for (let index = start + 1; index < end; index++) {
      if (points[index].y < points[minimum].y) minimum = index;
      if (points[index].y > points[maximum].y) maximum = index;
    }
    indices.add(start);
    indices.add(end - 1);
    indices.add(minimum);
    indices.add(maximum);
  }
  return [...indices].sort((a, b) => a - b).map(index => points[index]);
}
