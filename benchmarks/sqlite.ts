// In-memory SQLite prepared INSERT, SELECT, and range query benchmark.
import { DatabaseSync } from "andromeda:sqlite";

const db = new DatabaseSync(":memory:");
db.exec("CREATE TABLE items (id INTEGER PRIMARY KEY, name TEXT, score REAL)");
const insert = db.prepare("INSERT INTO items (name, score) VALUES (?, ?)");
const selectOne = db.prepare("SELECT id, name, score FROM items WHERE id = ?");
const selectTop = db.prepare("SELECT id, name FROM items WHERE score >= ? LIMIT 10");

for (let i = 1; i <= 300; i++) {
  insert.run(`item_${i}`, i * 1.5);
  const row = selectOne.get(i) as { id: number; name: string; score: number };
  if (row.id !== i) throw new Error("sqlite row mismatch");
}
const top = selectTop.all(200) as unknown[];
if (top.length !== 10) throw new Error("sqlite range mismatch");
db.close();
