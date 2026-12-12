import { readFileSync } from "node:fs";
import { PackError, parsePack } from "../src/core/pack.ts";

const files = process.argv.slice(2);
if (files.length === 0) {
  console.error("usage: npm run pack:lint <file...>");
  process.exit(2);
}

let bad = 0;
for (const path of files) {
  try {
    const pack = parsePack(readFileSync(path, "utf8"));
    console.log(`${path}: ok (${pack.id} ${pack.version}, ${Object.keys(pack.capabilities).length} capabilities)`);
  } catch (e) {
    bad++;
    if (e instanceof PackError) {
      console.error(`${path}: ${e.issues.length} issue(s)`);
      for (const i of e.issues) console.error(`  ${i.rule} ${i.path || "(root)"}: ${i.detail}`);
    } else {
      console.error(`${path}: ${(e as Error).message}`);
    }
  }
}
process.exit(bad > 0 ? 1 : 0);
