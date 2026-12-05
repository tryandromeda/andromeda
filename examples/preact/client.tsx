/** @jsxImportSource preact */
import { hydrate } from "preact";
import { GuestbookApp, type InitialData, Site } from "./components.js";

const dataEl = document.getElementById("__INITIAL_DATA__");
const rootEl = document.getElementById("app");

if (dataEl && rootEl) {
  const data = JSON.parse(dataEl.textContent || "{}") as InitialData;
  hydrate(
    <Site.Provider value={{ name: data.siteName, now: data.now }}>
      <GuestbookApp initialMessages={data.messages} initialForm={data.form} />
    </Site.Provider>,
    rootEl,
  );
}
