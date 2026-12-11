"use strict";

const fs = require("fs");
const path = require("path");
const { parseCatalog } = require("./catalog");

const indexPath = path.join(__dirname, "..", "index.json");

function main() {
  const entries = parseCatalog(fs.readFileSync(indexPath, "utf8"));
  process.stdout.write(`Validated ${entries.length} catalog entries.\n`);
}

try {
  main();
} catch (error) {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
}
