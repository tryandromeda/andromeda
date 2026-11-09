const sources = [
  {
    source: "../../tests/metrics.json",
    destination: "../static/data/metrics.json",
  },
  {
    source: "../../benchmarks/results.json",
    destination: "../static/data/benchmarks.json",
  },
  {
    source: "../../benchmarks/history-view.mjs",
    destination: "../static/data/benchmark-history.mjs",
    json: false,
  },
];

for (const { source, destination, json = true } of sources) {
  const sourceUrl = new URL(source, import.meta.url);
  const destinationUrl = new URL(destination, import.meta.url);
  try {
    const content = await Deno.readTextFile(sourceUrl);
    if (json) JSON.parse(content);
    await Deno.writeTextFile(destinationUrl, content);
    console.log(`Updated ${destinationUrl.pathname}`);
  } catch (error) {
    if (error instanceof Deno.errors.NotFound) {
      console.log(
        `Source ${sourceUrl.pathname} not found. Keeping the recorded snapshot.`,
      );
    } else {
      throw error;
    }
  }
}

const historySource = new URL("../../benchmarks/history.mjs", import.meta.url);
try {
  await Deno.stat(historySource);
  const { loadHistory } = await import(historySource.href);
  const history = loadHistory();
  if (history.runs.length) {
    const destination = new URL(
      "../static/data/benchmark-history.json",
      import.meta.url,
    );
    await Deno.writeTextFile(
      destination,
      `${JSON.stringify(history, null, 2)}\n`,
    );
    console.log(
      `Updated ${destination.pathname} with ${history.runs.length} recorded runs`,
    );
  } else {
    console.log(
      "No benchmark history sources found. Keeping the recorded snapshot.",
    );
  }
} catch (error) {
  if (error instanceof Deno.errors.NotFound) {
    console.log(
      "Benchmark history generator not found. Keeping the recorded snapshot.",
    );
  } else {
    throw error;
  }
}
