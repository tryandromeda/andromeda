/** @jsxImportSource react */
import { hydrateRoot } from "react-dom/client";
import { BoardApp, BoardContext, type InitialData } from "./components.js";

const dataEl = document.getElementById("__INITIAL_DATA__");
const rootEl = document.getElementById("app");

if (dataEl && rootEl) {
  const data = JSON.parse(dataEl.textContent || "{}") as InitialData;
  hydrateRoot(
    rootEl,
    <BoardContext.Provider value={{ boardName: data.boardName }}>
      <BoardApp initialTasks={data.tasks} />
    </BoardContext.Provider>,
  );
}
