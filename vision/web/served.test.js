import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";

// gesture_web.py serves only the files it lists. A module the page imports but the server does not
// list leaves the page blank, and nothing else in these tests would notice.
test("every module the page imports is served by gesture_web.py", () => {
  const here = new URL(".", import.meta.url);
  const server = readFileSync(new URL("../gesture_web.py", here), "utf8");
  const missing = new Set();
  for (const file of readdirSync(here).filter((name) => name.endsWith(".js") && !name.endsWith(".test.js"))) {
    for (const [, name] of readFileSync(new URL(file, here), "utf8").matchAll(/from "\.\/([\w-]+\.js)"/g)) {
      if (!server.includes(`"/${name}": "${name}"`)) missing.add(name);
    }
  }
  assert.deepEqual([...missing], []);
});
