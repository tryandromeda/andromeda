// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
//
/** FNV-1a over code points. Nova: indexing a string past a non-BMP char panics, so use Array.from. */
function hashName(name: string): number {
  let hash = 0x811c9dc5;
  for (const ch of Array.from(name)) {
    hash ^= ch.codePointAt(0) ?? 0;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

/** mulberry32 PRNG, seeded from the name hash. */
function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type Rng = () => number;

const between = (rng: Rng, lo: number, hi: number) => lo + (hi - lo) * rng();

function pick<T>(rng: Rng, weighted: [T, number][]): T {
  let total = 0;
  for (const [, weight] of weighted) total += weight;
  let roll = rng() * total;
  for (const [value, weight] of weighted) {
    roll -= weight;
    if (roll < 0) return value;
  }
  return weighted[weighted.length - 1][0];
}

/** Round to one decimal place to keep the markup small. */
const n = (value: number) => String(Math.round(value * 10) / 10);

type Point = [number, number];

/** A closed Catmull-Rom curve through `points`, as cubic Béziers. */
function smoothClosedPath(points: Point[]): string {
  const count = points.length;
  const at = (i: number) => points[(i + count) % count];
  let d = `M${n(points[0][0])} ${n(points[0][1])}`;
  for (let i = 0; i < count; i++) {
    const [p0, p1, p2, p3] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
    const c1x = p1[0] + (p2[0] - p0[0]) / 6;
    const c1y = p1[1] + (p2[1] - p0[1]) / 6;
    const c2x = p2[0] - (p3[0] - p1[0]) / 6;
    const c2y = p2[1] - (p3[1] - p1[1]) / 6;
    d += `C${n(c1x)} ${n(c1y)} ${n(c2x)} ${n(c2y)} ${n(p2[0])} ${n(p2[1])}`;
  }
  return d + "Z";
}

/** Samples `radius(theta)` around (cx, cy), starting at the top. */
function radial(
  cx: number,
  cy: number,
  sx: number,
  sy: number,
  samples: number,
  radius: (theta: number) => number,
): Point[] {
  const points: Point[] = [];
  for (let i = 0; i < samples; i++) {
    const theta = -Math.PI / 2 + (i / samples) * Math.PI * 2;
    const r = radius(theta + Math.PI / 2);
    points.push([cx + Math.cos(theta) * sx * r, cy + Math.sin(theta) * sy * r]);
  }
  return points;
}

/** A polygon with each corner replaced by a quadratic curve of `corner` size. */
function roundedPolygonPath(vertices: Point[], corner: number): string {
  const count = vertices.length;
  const toward = (from: Point, to: Point): Point => {
    const dx = to[0] - from[0];
    const dy = to[1] - from[1];
    const length = Math.hypot(dx, dy);
    const t = Math.min(0.45, corner / length);
    return [from[0] + dx * t, from[1] + dy * t];
  };
  let d = "";
  for (let i = 0; i < count; i++) {
    const prev = vertices[(i - 1 + count) % count];
    const vertex = vertices[i];
    const next = vertices[(i + 1) % count];
    const a = toward(vertex, prev);
    const b = toward(vertex, next);
    d += `${i === 0 ? "M" : "L"}${n(a[0])} ${n(a[1])}`;
    d += `Q${n(vertex[0])} ${n(vertex[1])} ${n(b[0])} ${n(b[1])}`;
  }
  return d + "Z";
}

function rotate([x, y]: Point, cx: number, cy: number, degrees: number): Point {
  const rad = (degrees * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  return [cx + (x - cx) * cos - (y - cy) * sin, cy + (x - cx) * sin + (y - cy) * cos];
}

type Shape =
  | "round"
  | "organic"
  | "boxy"
  | "capsule"
  | "cloud"
  | "droplet"
  | "hexagon"
  | "triangle"
  | "sun"
  | "nub";

interface Body {
  /** Path data for the silhouette. */
  d: string;
  /** Extra shapes drawn *behind* the body (nub ears), same fill and stroke. */
  behind: string[];
  /** Where the face sits: pointed shapes carry their face lower. */
  faceY: number;
  /** How far apart the eyes may spread before leaving the body. */
  faceWidth: number;
}

function buildBody(shape: Shape, rng: Rng): Body {
  const size = between(rng, 33, 37.5);
  const stretch = between(rng, -0.07, 0.1);
  const sx = size * (1 + stretch);
  const sy = size * (1 - stretch * 0.6);
  const tilt = between(rng, -11, 11);
  const cx = 50;
  const cy = 51;

  switch (shape) {
    case "round":
      return {
        d: smoothClosedPath(radial(cx, cy, sx, sy, 24, () => 1)),
        behind: [],
        faceY: cy - 2,
        faceWidth: sx,
      };

    case "organic": {
      // Low harmonics with small amplitudes: lumpy, never spiky.
      const waves = [2, 3, 4].map((k) => ({
        k,
        amp: between(rng, 0.015, 0.06),
        phase: between(rng, 0, Math.PI * 2),
      }));
      const radius = (t: number) =>
        1 + waves.reduce((sum, w) => sum + w.amp * Math.cos(w.k * t + w.phase), 0);
      return {
        d: smoothClosedPath(radial(cx, cy, sx, sy, 36, radius)),
        behind: [],
        faceY: cy - 2,
        faceWidth: sx * 0.95,
      };
    }

    case "boxy": {
      // Superellipse, from a soft square to nearly flat-sided, slightly tilted.
      const exponent = between(rng, 2.7, 4.8);
      const points: Point[] = [];
      const samples = 48;
      for (let i = 0; i < samples; i++) {
        const t = (i / samples) * Math.PI * 2;
        const c = Math.cos(t);
        const s = Math.sin(t);
        const x = cx + sx * 0.93 * Math.sign(c) * Math.pow(Math.abs(c), 2 / exponent);
        const y = cy + sy * 0.93 * Math.sign(s) * Math.pow(Math.abs(s), 2 / exponent);
        points.push(rotate([x, y], cx, cy, tilt));
      }
      return { d: smoothClosedPath(points), behind: [], faceY: cy - 2, faceWidth: sx };
    }

    case "capsule": {
      // A stadium, wider than tall.
      const halfW = size * between(rng, 1.08, 1.2);
      const halfH = size * between(rng, 0.74, 0.86);
      const r = halfH;
      const left = cx - halfW;
      const right = cx + halfW;
      const top = cy - halfH;
      const bottom = cy + halfH;
      return {
        d: `M${n(left + r)} ${n(top)}H${n(right - r)}` +
          `A${n(r)} ${n(r)} 0 0 1 ${n(right - r)} ${n(bottom)}` +
          `H${n(left + r)}A${n(r)} ${n(r)} 0 0 1 ${n(left + r)} ${n(top)}Z`,
        behind: [],
        faceY: cy - 1,
        faceWidth: halfW,
      };
    }

    case "cloud": {
      // |cos| gives rounded lobes with soft creases between them.
      const lobes = 5 + Math.floor(rng() * 3);
      const depth = between(rng, 0.09, 0.14);
      const radius = (t: number) =>
        1 - depth + depth * 1.6 * Math.abs(Math.cos((lobes * t) / 2));
      return {
        d: smoothClosedPath(radial(cx, cy, sx, sy, lobes * 10, radius)),
        behind: [],
        faceY: cy - 1,
        faceWidth: sx * 0.9,
      };
    }

    case "sun": {
      // Shallow, even scallops.
      const petals = 8 + Math.floor(rng() * 4);
      const depth = between(rng, 0.05, 0.08);
      const radius = (t: number) => 1 - depth + depth * Math.cos(petals * t);
      return {
        d: smoothClosedPath(radial(cx, cy, sx, sy, petals * 6, radius)),
        behind: [],
        faceY: cy - 1,
        faceWidth: sx * 0.9,
      };
    }

    case "droplet": {
      // A round body pulled up into a soft point at the top.
      const tip = between(rng, 0.2, 0.32);
      const radius = (t: number) => 1 + tip * Math.pow(Math.max(0, Math.cos(t)), 7);
      return {
        d: smoothClosedPath(radial(cx, cy + 4, sx * 0.95, sy * 0.95, 40, radius)),
        behind: [],
        faceY: cy + 3,
        faceWidth: sx * 0.9,
      };
    }

    case "hexagon": {
      const vertices: Point[] = [];
      for (let i = 0; i < 6; i++) {
        const angle = (Math.PI / 3) * i + Math.PI / 6;
        vertices.push(
          rotate([cx + Math.cos(angle) * size * 1.08, cy + Math.sin(angle) * size * 1.08], cx, cy, tilt),
        );
      }
      return {
        d: roundedPolygonPath(vertices, between(rng, 7, 11)),
        behind: [],
        faceY: cy - 1,
        faceWidth: size * 0.95,
      };
    }

    case "triangle": {
      // Point-up and heavily rounded. The face sits low, near the centroid.
      const r = size * 1.32;
      const ty = cy + 8;
      const vertices: Point[] = [0, 1, 2].map((i) => {
        const angle = -Math.PI / 2 + (i * Math.PI * 2) / 3;
        return rotate([cx + Math.cos(angle) * r, ty + Math.sin(angle) * r * 0.92], cx, ty, tilt * 0.6);
      });
      return {
        d: roundedPolygonPath(vertices, between(rng, 13, 18)),
        behind: [],
        faceY: ty + 4,
        faceWidth: size * 0.75,
      };
    }

    case "nub": {
      // A round body with one or two small bumps (ears or antennae).
      const pair = rng() < 0.65;
      const angle = between(rng, 32, 52);
      const nubRadius = size * between(rng, 0.2, 0.27);
      const reach = size * 0.98;
      const nubs = (pair ? [-angle, angle] : [between(rng, -20, 20)]).map((deg) => {
        const rad = ((deg - 90) * Math.PI) / 180;
        return `<circle cx="${n(cx + Math.cos(rad) * sx * 0.95 * reach / size)}" ` +
          `cy="${n(cy + Math.sin(rad) * sy * reach / size)}" r="${n(nubRadius)}"/>`;
      });
      return {
        d: smoothClosedPath(radial(cx, cy + 2, sx * 0.95, sy * 0.93, 24, () => 1)),
        behind: nubs,
        faceY: cy,
        faceWidth: sx * 0.9,
      };
    }
  }
}

interface Palette {
  fill: string;
  outline: string;
  ink: string;
}

/** Light pastel palette in OKLCH, so every hue has the same perceived lightness and dark eyes always read. */
function buildPalette(rng: Rng): Palette {
  const hue = Math.floor(rng() * 360);
  const [lightLo, lightHi, chromaLo, chromaHi] = pick<[number, number, number, number]>(rng, [
    [[0.86, 0.9, 0.07, 0.1], 50], // pastel
    [[0.92, 0.94, 0.035, 0.055], 15], // pale
    [[0.78, 0.82, 0.1, 0.13], 20], // mid
    [[0.8, 0.84, 0.14, 0.17], 15], // bright
  ]);
  const chroma = between(rng, chromaLo, chromaHi);
  // Yellows below L≈0.9 look olive, so lift them.
  const yellowish = hue >= 70 && hue <= 135;
  const light = Math.max(between(rng, lightLo, lightHi), yellowish ? 0.9 : 0);
  const fmt = (value: number) => String(Math.round(value * 1000) / 1000);
  return {
    fill: `oklch(${fmt(light)} ${fmt(chroma)} ${hue})`,
    // Same hue, darker and greyer.
    outline: `oklch(${fmt(light - 0.36)} ${fmt(chroma * 0.6)} ${hue})`,
    ink: `oklch(0.24 0.035 ${hue})`,
  };
}

interface Face {
  markup: string;
  /** How far (viewBox units) the eyes can follow the pointer before leaving the body. */
  gazeTravel: number;
}

function buildFace(rng: Rng, body: Body, ink: string): Face {
  // Rounded pill eyes, big enough to still show at 18px.
  const height = between(rng, 12, 18);
  const width = height * between(rng, 0.45, 0.8);
  const corner = (width / 2) * between(rng, 0.8, 1);
  const spread = Math.min(body.faceWidth * 0.42, between(rng, 10, 14.5));
  const lean = between(rng, -9, 9);
  const gazeX = between(rng, -3.5, 3.5);
  const gazeY = between(rng, -2.5, 2.5);
  const eyeY = body.faceY + gazeY;

  const eye = (side: -1 | 1) => {
    const x = 50 + gazeX + side * spread;
    // Mirrored lean. The wrapping group is what eye-tracking.js transforms.
    return `<g class="blob-eye" data-side="${side}">` +
      `<rect x="${n(x - width / 2)}" y="${n(eyeY - height / 2)}" ` +
      `width="${n(width)}" height="${n(height)}" rx="${n(corner)}" ` +
      `transform="rotate(${n(lean * side)} ${n(x)} ${n(eyeY)})"/></g>`;
  };

  let mouth = "";
  const mouthRoll = rng();
  if (mouthRoll < 0.22) {
    // A small smile.
    const y = eyeY + height / 2 + 5;
    const x = 50 + gazeX;
    mouth = `<path d="M${n(x - 4)} ${n(y)}Q${n(x)} ${n(y + 3.5)} ${n(x + 4)} ${n(y)}" ` +
      `fill="none" stroke="${ink}" stroke-width="2.2" stroke-linecap="round"/>`;
  } else if (mouthRoll < 0.3) {
    // A little "o".
    const y = eyeY + height / 2 + 6;
    mouth = `<ellipse cx="${n(50 + gazeX)}" cy="${n(y)}" rx="2.4" ry="2.8" fill="${ink}"/>`;
  }

  // Room to the body's edge for the outer eye, less a margin, clamped to 4..11.
  const room = body.faceWidth - (spread + Math.abs(gazeX)) - width / 2 - 4;
  const gazeTravel = Math.max(4, Math.min(11, room));

  return {
    markup: `<g class="blob-eyes" fill="${ink}">${eye(-1)}${eye(1)}</g>` +
      (mouth ? `<g class="blob-mouth">${mouth}</g>` : ""),
    gazeTravel,
  };
}

/** Inline `<svg>` blob avatar markup for `username`, `size` CSS pixels square. */
export function avatarHtml(username: string, size = 40): string {
  const rng = seeded(hashName(username));

  // Draw order matters, see the top of this file.
  const shape = pick<Shape>(rng, [
    ["round", 16],
    ["organic", 16],
    ["boxy", 14],
    ["capsule", 8],
    ["cloud", 9],
    ["droplet", 8],
    ["hexagon", 7],
    ["triangle", 8],
    ["sun", 7],
    ["nub", 7],
  ]);
  const body = buildBody(shape, rng);
  const palette = buildPalette(rng);
  const face = buildFace(rng, body, palette.ink);

  // Seeded blink timing so avatars don't blink in unison.
  const period = between(rng, 5.5, 9.5);
  const delay = -between(rng, 0, period);

  return `<svg class="blob-avatar" width="${size}" height="${size}" viewBox="0 0 100 100" ` +
    `style="--blink-period:${n(period)}s;--blink-delay:${n(delay)}s" ` +
    `data-gaze="${n(face.gazeTravel)}" ` +
    `role="img" aria-label="${escapeAttr(username)}" xmlns="http://www.w3.org/2000/svg">` +
    `<g class="blob-body">` +
    `<g fill="${palette.fill}" stroke="${palette.outline}" stroke-width="2.4" stroke-linejoin="round">` +
    body.behind.join("") +
    `<path d="${body.d}"/>` +
    `</g>` +
    face.markup +
    `</g>` +
    `</svg>`;
}

// Plain-string replaceAll, not regex (Nova regex hazards).
function escapeAttr(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}
