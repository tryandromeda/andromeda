import { App, staticFiles } from "fresh";
import { type State } from "./utils.ts";
import { defaultSiteConfig } from "./utils/meta.ts";
import "jsr:@std/dotenv@0.225.5/load";

export const app = new App<State>();

app.appWrapper(({ Component }) => {
  return (
    <html lang="en" class="dark">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1.0" />
        <title>{defaultSiteConfig.name}</title>
        <meta name="description" content={defaultSiteConfig.description} />
        <link rel="stylesheet" href="/styles.css" />
        <link rel="stylesheet" href="/site.css" />
        <link rel="icon" href="/logo.svg" />
        <link rel="manifest" href="/manifest.json" />
        <meta name="theme-color" content="#0c0c0c" />
        <link rel="apple-touch-icon" href="/logo.svg" />
        <link
          rel="alternate"
          type="application/rss+xml"
          title="Andromeda Blog RSS Feed"
          href="/blog/rss.xml"
        />
        <link
          rel="alternate"
          type="application/atom+xml"
          title="Andromeda Blog Atom Feed"
          href="/blog/atom.xml"
        />
        <link
          rel="alternate"
          type="application/feed+json"
          title="Andromeda Blog JSON Feed"
          href="/blog/feed.json"
        />
      </head>
      <body class="min-h-screen bg-base text-text">
        <Component />
      </body>
    </html>
  );
});

app.use(staticFiles());
app.fsRoutes();

app.get("/docs", () => {
  return new Response(null, {
    status: 302,
    headers: { Location: "/docs/index" },
  });
});

if (import.meta.main) {
  await app.listen();
}
