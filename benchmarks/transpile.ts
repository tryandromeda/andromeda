// OXC TypeScript and JSX transpilation benchmark.
import { transpile } from "andromeda:transpile";

const source = `
interface Props { name: string; count: number; items: string[]; }
export function Widget({ name, count, items }: Props) {
  const doubled: number = count * 2;
  return (
    <section className="card">
      <h2>{name}: {doubled}</h2>
      <ul>{items.map((item) => <li key={item}>{item}</li>)}</ul>
    </section>
  );
}
`;

for (let i = 0; i < 200; i++) {
  const output = transpile(source, { filename: "Widget.tsx" });
  if (!output.includes("Widget")) throw new Error("transpile mismatch");
}
