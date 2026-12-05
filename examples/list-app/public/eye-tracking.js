// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Makes blob avatar eyes inside `[data-eye-track]` follow the pointer, modelled on blobatar.dev.
// The near eye travels less and squashes, which gives the 3D turn. Only writes `transform` attributes.

(() => {
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;

  // Constants measured on blobatar.dev. Distances are in avatar widths.
  const FULL_STRENGTH_AT = 0.24;
  const NEAR_EYE_TRAVEL_LOSS = 0.17; // near eye moved 9.8 vs 11.8
  const NEAR_EYE_SQUASH = 0.23; // near eye's width went to 0.77
  const LOOK_UP_SQUASH = 0.14; // heights went to ~0.86 looking up…
  const LOOK_DOWN_SQUASH = 0.05; // …and ~0.95 looking down
  const VERTICAL_TRAVEL = 0.93; // up/down travel ran a little under sideways
  const MOUTH_FOLLOW = 0.45;
  const EASE = 0.18; // fraction of the remaining distance covered per frame

  const avatars = Array.from(
    document.querySelectorAll("[data-eye-track] svg.blob-avatar"),
  ).map((svg) => ({
    svg,
    travel: Number(svg.dataset.gaze) || 8,
    eyes: Array.from(svg.querySelectorAll(".blob-eye")).map((group) => {
      const rect = group.querySelector("rect");
      const x = Number(rect.getAttribute("x"));
      const y = Number(rect.getAttribute("y"));
      return {
        group,
        side: Number(group.dataset.side) || 0,
        cx: x + Number(rect.getAttribute("width")) / 2,
        cy: y + Number(rect.getAttribute("height")) / 2,
      };
    }),
    mouth: svg.querySelector(".blob-mouth"),
    current: { x: 0, y: 0 },
  }));
  if (avatars.length === 0) return;

  let pointer = null;
  let frame = 0;

  /** Where the gaze is heading: a vector of length ≤ 1 toward the pointer. */
  function target(avatar) {
    if (!pointer) return { x: 0, y: 0 };
    const box = avatar.svg.getBoundingClientRect();
    const dx = pointer.x - (box.left + box.width / 2);
    const dy = pointer.y - (box.top + box.height / 2);
    const distance = Math.hypot(dx, dy);
    if (distance < 1) return { x: 0, y: 0 };
    const strength = Math.min(1, distance / (box.width * FULL_STRENGTH_AT));
    return { x: (dx / distance) * strength, y: (dy / distance) * strength };
  }

  function apply(avatar) {
    const { x, y } = avatar.current;
    const travel = avatar.travel;
    const verticalSquash = 1 - (y < 0 ? LOOK_UP_SQUASH : LOOK_DOWN_SQUASH) * Math.abs(y);
    for (const eye of avatar.eyes) {
      // How much this eye is on the side being looked toward (0 for the far eye).
      const near = Math.max(0, eye.side * x);
      const offsetX = x * travel * (1 - NEAR_EYE_TRAVEL_LOSS * near);
      const offsetY = y * travel * VERTICAL_TRAVEL;
      const scaleX = 1 - NEAR_EYE_SQUASH * near;
      eye.group.setAttribute(
        "transform",
        `translate(${(offsetX + eye.cx).toFixed(2)} ${(offsetY + eye.cy).toFixed(2)}) ` +
          `scale(${scaleX.toFixed(3)} ${verticalSquash.toFixed(3)}) ` +
          `translate(${(-eye.cx).toFixed(2)} ${(-eye.cy).toFixed(2)})`,
      );
    }
    if (avatar.mouth) {
      avatar.mouth.setAttribute(
        "transform",
        `translate(${(x * travel * MOUTH_FOLLOW).toFixed(2)} ${
          (y * travel * MOUTH_FOLLOW * VERTICAL_TRAVEL).toFixed(2)
        })`,
      );
    }
  }

  function tick() {
    frame = 0;
    let moving = false;
    for (const avatar of avatars) {
      const goal = target(avatar);
      const dx = goal.x - avatar.current.x;
      const dy = goal.y - avatar.current.y;
      if (Math.abs(dx) < 0.001 && Math.abs(dy) < 0.001) continue;
      avatar.current.x += dx * EASE;
      avatar.current.y += dy * EASE;
      apply(avatar);
      moving = true;
    }
    // Stop animating once everything has settled.
    if (moving) frame = requestAnimationFrame(tick);
  }

  const kick = () => {
    if (!frame) frame = requestAnimationFrame(tick);
  };

  document.addEventListener("pointermove", (event) => {
    pointer = { x: event.clientX, y: event.clientY };
    kick();
  }, { passive: true });

  // Recentre when the pointer leaves the window or focus is lost.
  document.documentElement.addEventListener("mouseleave", () => {
    pointer = null;
    kick();
  });
  window.addEventListener("blur", () => {
    pointer = null;
    kick();
  });
  // Scrolling moves the avatar under a still pointer.
  window.addEventListener("scroll", kick, { passive: true });
})();
