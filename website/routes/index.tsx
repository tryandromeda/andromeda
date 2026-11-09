import BenchmarkHistory from "../components/BenchmarkHistory.tsx";
import Footer from "../components/Footer.tsx";
import Meta from "../components/Meta.tsx";
import NavBar from "../components/NavBar.tsx";
import TestResults from "../components/TestResults.tsx";
import BenchmarkResults from "../islands/BenchmarkResults.tsx";
import InstallToggle from "../islands/InstallToggle.tsx";
import benchmarks from "../static/data/benchmarks.json" with { type: "json" };
import metrics from "../static/data/metrics.json" with { type: "json" };
import { createHomePageMeta } from "../utils/meta.ts";

const features = [
  {
    name: "JavaScript engine",
    andromeda: "Nova",
    node: "V8",
    link: "https://trynova.dev/",
  },
  {
    name: "TypeScript execution",
    andromeda: "Built in via Oxc",
    node: "Version-dependent type stripping",
    link: "/docs/quick-start",
  },
  {
    name: "HTTP server",
    andromeda: "Andromeda.serve()",
    node: "node:http",
    link: "/docs/api/index",
  },
  {
    name: "Web APIs",
    andromeda: "In progress. Results below.",
    node: "Available, coverage varies",
    link: "#tests",
  },
  {
    name: "2D canvas / PNG export",
    andromeda: "Built in via WGPU",
    node: "External package",
    link: "/docs/api/index",
  },
  {
    name: "SQLite",
    andromeda: "Built in",
    node: "node:sqlite in recent versions",
    link: "/docs/api/index",
  },
  {
    name: "Formatter / linter",
    andromeda: "Built in",
    node: "External tools",
    link: "/docs/cli-reference",
  },
  {
    name: "Node.js ecosystem compatibility",
    andromeda: "Not a drop-in replacement",
    node: "Native",
    link: "/docs/faq",
  },
];

export default function Home() {
  return (
    <>
      <Meta meta={createHomePageMeta()} />
      <NavBar />
      <main class="results-site" id="main-content">
        <section class="intro" aria-labelledby="intro-title">
          <div class="intro-kicker">
            <span class="project-status">In active development</span>
            <a href="https://github.com/tryandromeda/andromeda/releases">
              Releases ↗
            </a>
          </div>
          <h1 id="intro-title">A different foundation for JavaScript.</h1>
          <p class="intro-description">
            Andromeda is a JavaScript and TypeScript runtime written in Rust,
            powered by <a href="https://trynova.dev/">Nova</a> and{" "}
            <a href="https://oxc.rs/">Oxc</a>. Native tooling, Web APIs, and
            GPU-backed canvas. No setup required.
          </p>
          <p class="intro-caveat">
            Early software. Not yet recommended for production. Here is what
            works, what fails, and how it performs.
          </p>
          <div class="intro-links">
            <a href="/docs/quick-start">Get started ↗</a>
            <a href="/docs/index">Documentation ↗</a>
            <a href="https://github.com/tryandromeda/andromeda">
              Source code ↗
            </a>
          </div>
          <InstallToggle />
          <nav class="section-nav" aria-label="On this page">
            <a href="#features">01 Features</a>
            <a href="#tests">02 Tests</a>
            <a href="#benchmarks">03 Benchmarks</a>
          </nav>
        </section>
        <section class="report-section" aria-labelledby="features">
          <div class="section-heading">
            <h2 id="features">Feature comparison</h2>
            <span class="section-index">01 / 03</span>
          </div>
          <p class="section-note">
            A practical overview, not a standards compliance claim. Node
            features depend on the installed version.
          </p>
          <div class="table-scroll">
            <table class="results-table feature-table">
              <caption class="sr-only">
                Andromeda and Node feature comparison
              </caption>
              <thead>
                <tr>
                  <th scope="col">Feature</th>
                  <th scope="col" class="andromeda-color">Andromeda</th>
                  <th scope="col" class="node-color">Node.js</th>
                </tr>
              </thead>
              <tbody>
                {features.map((feature) => (
                  <tr key={feature.name}>
                    <th scope="row">
                      <a href={feature.link}>{feature.name}</a>
                    </th>
                    <td>{feature.andromeda}</td>
                    <td>{feature.node}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
        <section class="report-section" aria-labelledby="tests">
          <TestResults metrics={metrics} />
        </section>
        <section class="report-section" aria-labelledby="benchmarks">
          <BenchmarkResults report={benchmarks} />
          <BenchmarkHistory />
        </section>
        <section class="project-links" aria-labelledby="contribute">
          <h2 id="contribute">Built in the open.</h2>
          <p>
            Follow development, report a failing case, or help implement the
            next API.
          </p>
          <div class="intro-links">
            <a href="/docs/contributing">Contributing ↗</a>
            <a href="https://github.com/tryandromeda/andromeda/issues">
              Open issues ↗
            </a>
            <a href="https://discord.gg/tgjAnX2Ny3">Discord ↗</a>
          </div>
        </section>
      </main>
      <Footer />
    </>
  );
}
