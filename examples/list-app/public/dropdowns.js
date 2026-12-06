// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Dropdown behaviour for `<details class="dropdown">`: close on outside click or Escape,
// one open at a time, keep panels on screen, focus a text field on open.

(() => {
  const EDGE = 8;
  const openDropdowns = () => document.querySelectorAll("details.dropdown[open]");

  document.addEventListener("click", (event) => {
    for (const dropdown of openDropdowns()) {
      if (!dropdown.contains(event.target)) dropdown.open = false;
    }
  });

  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    for (const dropdown of openDropdowns()) {
      dropdown.open = false;
      dropdown.querySelector("summary")?.focus();
    }
  });

  // `toggle` doesn't bubble, so listen in the capture phase.
  document.addEventListener("toggle", (event) => {
    const dropdown = event.target;
    if (!(dropdown instanceof HTMLDetailsElement)) return;
    if (!dropdown.classList.contains("dropdown") || !dropdown.open) return;

    for (const other of openDropdowns()) {
      if (other !== dropdown) other.open = false;
    }

    const panel = dropdown.querySelector(".dropdown-panel");
    if (!panel) return;
    panel.style.transform = "";
    const rect = panel.getBoundingClientRect();
    // clientWidth, not innerWidth: on phones the open panel widens innerWidth too.
    const viewport = document.documentElement.clientWidth;
    const overflow = rect.right - (viewport - EDGE);
    if (overflow > 0) {
      const shift = Math.min(overflow, rect.left - EDGE);
      panel.style.transform = `translateX(${-shift}px)`;
    }

    panel.querySelector("input[type=text]")?.focus();
  }, true);
})();
