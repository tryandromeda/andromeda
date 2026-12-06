// Call OpenRouter's OpenAI-compatible chat completions API with fetch.
import { env } from "andromeda:process";

interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

interface ChatCompletion {
  id: string;
  model: string;
  choices: {
    index: number;
    message: ChatMessage;
    finish_reason: string;
  }[];
  usage?: {
    prompt_tokens: number;
    completion_tokens: number;
    total_tokens: number;
  };
  error?: { message: string; code?: number };
}

async function main() {
  const apiKey = env.get("OPENROUTER_API_KEY");
  if (!apiKey) {
    throw new Error(
      "OPENROUTER_API_KEY is not set. Get a key at https://openrouter.ai/keys",
    );
  }

  // Free model by default. If it goes away, pick one from https://openrouter.ai/models?max_price=0
  const model = env.get("OPENROUTER_MODEL") ??
    "meta-llama/llama-3.3-70b-instruct:free";

  const messages: ChatMessage[] = [
    { role: "system", content: "You are a concise assistant." },
    { role: "user", content: "In one sentence, what is the Andromeda runtime?" },
  ];

  console.log("POST https://openrouter.ai/api/v1/chat/completions");
  console.log("  model:", model);

  const requestInit: RequestInit = {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${apiKey}`,
      "Content-Type": "application/json",
      // Optional OpenRouter attribution headers (shown on your dashboard).
      "HTTP-Referer": "https://github.com/tryandromeda/andromeda",
      "X-Title": "Andromeda fetch example",
    },
    body: JSON.stringify({
      model,
      messages,
      max_tokens: 256,
      temperature: 0.7,
    }),
  };

  // Free models often return 429/5xx, so retry with backoff and honor Retry-After
  const MAX_ATTEMPTS = 4;
  let res!: Response;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    res = await fetch(
      "https://openrouter.ai/api/v1/chat/completions",
      requestInit,
    );
    console.log(`  status: ${res.status} ${res.statusText} (attempt ${attempt})`);

    const retryable = res.status === 429 || res.status >= 500;
    if (!retryable || attempt === MAX_ATTEMPTS) break;

    // Retry-After is in seconds
    const retryAfter = Number(res.headers.get("retry-after"));
    const delayMs = Number.isFinite(retryAfter) && retryAfter > 0 ?
      retryAfter * 1000 :
      attempt * 1500;
    // Drain the body before retrying
    await res.text();
    console.log(`  rate limited; retrying in ${delayMs}ms...`);
    await new Promise((r) => setTimeout(r, delayMs));
  }

  const data = await res.json() as ChatCompletion;

  if (!res.ok || data.error) {
    if (res.status === 429) {
      throw new Error(
        "OpenRouter rate limit (429). Free models have tight per-minute/daily " +
          "limits and shared upstream providers. Wait a bit, try another free " +
          "model via OPENROUTER_MODEL (e.g. meta-llama/llama-3.3-70b-instruct:free), " +
          "or add credits at https://openrouter.ai/settings/credits to raise limits.",
      );
    }
    throw new Error(
      `OpenRouter request failed: ${data.error?.message ?? res.statusText}`,
    );
  }

  const reply = data.choices[0]?.message?.content ?? "(no content)";

  console.log("");
  console.log("Assistant:");
  console.log("  " + reply.trim());

  if (data.usage) {
    console.log("");
    console.log(
      `Tokens — prompt: ${data.usage.prompt_tokens}, ` +
        `completion: ${data.usage.completion_tokens}, ` +
        `total: ${data.usage.total_tokens}`,
    );
  }
}

main().catch((err) => {
  console.error("openrouter failed:", err?.message ?? String(err));
  throw err;
});
