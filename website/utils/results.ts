export interface TestSuite {
  total_tests: number;
  pass: number;
  fail: number;
  crash: number;
  timeout: number;
  skip: number;
  pass_rate: number;
}

export interface RuntimeResult {
  error?: string;
  samples_ms?: number[];
  min_ms?: number;
  max_ms?: number;
  mean_ms?: number;
  median_ms?: number;
  standard_deviation_ms?: number;
}

export interface BenchmarkReport {
  schema_version: number;
  generated_at: string;
  measurement: string;
  configuration: { samples: number; warmup: number; timeout_ms: number };
  system: { platform: string; architecture: string; cpu: string };
  runtimes: Record<
    string,
    { executable: string; version?: string; error?: string }
  >;
  benchmarks: {
    name: string;
    category?: string;
    checksum: string | null;
    results: Record<string, RuntimeResult>;
    andromeda_over_node?: number;
    relative_to_node?: Record<string, number>;
  }[];
}

export function formatTime(value: number | undefined) {
  return value !== undefined && Number.isFinite(value)
    ? `${value.toFixed(2)} ms`
    : "N/A";
}
