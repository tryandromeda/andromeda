// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// "Import a list" form: reads a chosen or dropped file into the textarea, with its extension and name.

(() => {
  const form = document.querySelector(".import-form");
  if (!form) return;
  const details = form.closest("details");
  const drop = form.querySelector("[data-import-drop]");
  const label = form.querySelector("[data-import-label]");
  const fileInput = form.querySelector("[data-import-file]");
  const text = form.querySelector("[data-import-text]");
  const hint = form.querySelector("[data-import-hint]");
  const fileName = form.querySelector("[data-import-filename]");
  const MAX_BYTES = 1_000_000;

  const status = (message, isError) => {
    label.hidden = false;
    label.textContent = message;
    label.classList.toggle("error", !!isError);
  };

  async function load(file) {
    if (!file) return;
    if (file.size > MAX_BYTES) {
      status(`${file.name} is too big — imports are limited to 1 MB.`, true);
      return;
    }
    const contents = await file.text();
    text.value = contents;
    const dot = file.name.lastIndexOf(".");
    hint.value = dot === -1 ? "" : file.name.slice(dot + 1).toLowerCase();
    fileName.value = file.name;
    const lines = contents.split("\n").filter((line) => line.trim()).length;
    status(`Loaded ${file.name} (${lines} ${lines === 1 ? "line" : "lines"}). Check it below, then import.`);
  }

  fileInput.addEventListener("change", () => load(fileInput.files[0]));

  // Editing the text forgets the loaded file's name and type.
  text.addEventListener("input", () => {
    hint.value = "";
    fileName.value = "";
  });

  const hasFiles = (event) => Array.from(event.dataTransfer?.types ?? []).includes("Files");

  for (const target of [drop, text]) {
    target.addEventListener("dragover", (event) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      drop.classList.add("file-drag");
    });
    target.addEventListener("dragleave", () => drop.classList.remove("file-drag"));
    target.addEventListener("drop", (event) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      drop.classList.remove("file-drag");
      load(event.dataTransfer.files[0]);
    });
  }

  // Dragging a file onto the page opens the import form.
  window.addEventListener("dragenter", (event) => {
    if (hasFiles(event) && details && !details.open) details.open = true;
  });
})();
