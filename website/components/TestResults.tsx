import type { TestSuite } from "../utils/results.ts";

interface Props {
  metrics: {
    project: string;
    version: string;
    wpt: { overall: TestSuite; suites: Record<string, TestSuite> };
  };
}

export default function TestResults({ metrics }: Props) {
  const overall = metrics.wpt.overall;
  const suites = Object.entries(metrics.wpt.suites).sort(([left], [right]) =>
    left.localeCompare(right)
  );
  return (
    <>
      <div class="section-heading">
        <h2 id="tests">Tests</h2>
        <a href="/data/metrics.json">Raw JSON ↗</a>
      </div>
      <p class="section-note">
        Web Platform Tests · recorded runtime v{metrics.version}{" "}
        · project harness snapshot
      </p>
      <div class="test-summary">
        <span>
          <strong>{overall.total_tests.toLocaleString("en-US")}</strong> tests
        </span>
        <span class="status-pass">
          <strong>{overall.pass.toLocaleString("en-US")}</strong> passed
        </span>
        <span class="status-fail">
          <strong>{overall.fail.toLocaleString("en-US")}</strong> failed
        </span>
        <span>
          <strong>{overall.pass_rate.toFixed(2)}%</strong> pass rate
        </span>
      </div>
      <div class="table-scroll">
        <table class="results-table tests-table">
          <caption class="sr-only">Web Platform Test results by suite</caption>
          <thead>
            <tr>
              <th scope="col">Suite</th>
              <th scope="col">Total</th>
              <th scope="col">Pass</th>
              <th scope="col">Fail</th>
              <th scope="col">Crash</th>
              <th scope="col">Timeout</th>
              <th scope="col">Skip</th>
              <th scope="col">Pass rate</th>
            </tr>
          </thead>
          <tbody>
            {suites.map(([name, suite]) => (
              <tr key={name}>
                <th scope="row">{name}</th>
                <td>{suite.total_tests}</td>
                <td class="status-pass">{suite.pass}</td>
                <td class="status-fail">{suite.fail}</td>
                <td>{suite.crash}</td>
                <td>{suite.timeout}</td>
                <td>{suite.skip}</td>
                <td>
                  <div class="rate-cell">
                    <span>{suite.pass_rate.toFixed(1)}%</span>
                    <span class="rate-track" aria-hidden="true">
                      <span style={{ width: `${suite.pass_rate}%` }} />
                    </span>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <th scope="row">Overall</th>
              <td>{overall.total_tests}</td>
              <td class="status-pass">{overall.pass}</td>
              <td class="status-fail">{overall.fail}</td>
              <td>{overall.crash}</td>
              <td>{overall.timeout}</td>
              <td>{overall.skip}</td>
              <td>{overall.pass_rate.toFixed(1)}%</td>
            </tr>
          </tfoot>
        </table>
      </div>
      <p class="section-note">
        This snapshot is not a live run or a claim of WinterTC compliance.
        Crashes, timeouts, and skipped tests remain visible. Results from
        different harnesses are not directly comparable.{" "}
        <a href="https://github.com/tryandromeda/andromeda/tree/main/tests">
          Test harness ↗
        </a>
      </p>
    </>
  );
}
