import { env } from "andromeda:process";

console.log(env.set("HI", "Hello, World!"));
console.log(env.get("HI"));
console.log(env.remove("HI"));
console.log(env.get("HI"));
