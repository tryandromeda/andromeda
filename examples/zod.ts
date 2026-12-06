// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { z } from "https://esm.sh/zod@4";

const UserSchema = z.object({
  id: z.number().int().positive(),
  username: z.string().min(3).max(20),
  email: z.email(),
  role: z.enum(["admin", "member", "guest"]).default("member"),
  tags: z.array(z.string()).default([]),
});

type User = z.infer<typeof UserSchema>;

// Valid input parses and applies defaults.
const valid: User = UserSchema.parse({
  id: 42,
  username: "andromeda",
  email: "dev@tryandromeda.dev",
  tags: ["runtime", "typescript"],
});
console.log("Parsed valid user:", JSON.stringify(valid));

// Invalid input returns structured issues via safeParse.
const invalid = UserSchema.safeParse({
  id: -5,
  username: "a",
  email: "not-an-email",
  role: "superuser",
});

if (!invalid.success) {
  console.log("Validation issues:");
  for (const issue of invalid.error.issues) {
    console.log(`  - ${issue.path.join(".")}: ${issue.message}`);
  }
}

// Coercion, transforms, and discriminated unions.
const PortSchema = z.coerce.number().int().min(1).max(65535);
console.log("Coerced port:", PortSchema.parse("8080"));

const EventSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("pixel"), x: z.number(), y: z.number(), color: z.string() }),
  z.object({ kind: z.literal("clear") }),
]);
console.log(
  "Discriminated union:",
  JSON.stringify(EventSchema.parse({ kind: "pixel", x: 4, y: 9, color: "#4aa5f0" })),
);
