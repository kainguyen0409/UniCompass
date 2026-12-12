import { randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

const template = readFileSync(new URL("../.env.example", import.meta.url), "utf8");
const contents = template.replace(/^JWT_SECRET=$/m, `JWT_SECRET=${randomBytes(32).toString("hex")}`);
try {
  writeFileSync(new URL("../.env", import.meta.url), contents, { flag: "wx", mode: 0o600 });
  console.log("Created server/.env with a private development key.");
} catch (error) {
  if (error.code !== "EEXIST") throw error;
  console.log("Kept the existing server/.env. Check JWT_SECRET there before starting the API.");
}
