export default function BenchmarkHistory() {
  return (
    <section aria-labelledby="benchmark-evolution">
      <div class="section-heading history-heading">
        <h3 id="benchmark-evolution">Performance evolution</h3>
        <a href="/data/benchmark-history.json">History JSON ↗</a>
      </div>
      <div
        data-benchmark-history
        data-source="/data/benchmark-history.json"
      >
        <p class="section-note">Loading recorded benchmark runs.</p>
      </div>
      <script type="module" src="/data/benchmark-history.mjs" />
      <noscript>
        <p class="section-note">
          Enable JavaScript to explore the recorded benchmark history.
        </p>
      </noscript>
    </section>
  );
}
