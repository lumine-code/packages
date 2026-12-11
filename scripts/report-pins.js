"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { isDeepStrictEqual } = require("node:util");
const { normalizeRepositoryOrigin, parseCatalog } = require("./catalog");

const catalogPath = path.join(__dirname, "..", "index.json");
const corePinPattern =
  /^github:lumine-code\/([a-z0-9][a-z0-9._-]*)#([a-f0-9]{40})$/;

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (error) {
    throw new Error(`Unable to read ${file}: ${error.message}`);
  }
}

function readBundledPins(manifestPath) {
  const { name, version, dependencies } = readJson(manifestPath) ?? {};
  if (
    name !== "lumine" ||
    typeof version !== "string" ||
    !dependencies ||
    typeof dependencies !== "object" ||
    Array.isArray(dependencies)
  ) {
    throw new Error("Expected a Core package.json with a dependencies object.");
  }

  const lock = readJson(
    path.join(path.dirname(manifestPath), "package-lock.json"),
  );
  const root = lock?.packages?.[""];
  if (
    lock?.lockfileVersion !== 3 ||
    root?.name !== name ||
    root.version !== version ||
    !isDeepStrictEqual(root.dependencies, dependencies)
  ) {
    throw new Error(
      "Core package-lock.json must be an npm v3 lock matching package.json.",
    );
  }

  const bundled = [];
  for (const dependency of Object.keys(dependencies).sort()) {
    const locked = lock.packages[`node_modules/${dependency}`];
    if (typeof locked?.version !== "string") {
      throw new Error(
        `Core package-lock.json is missing the direct dependency ${dependency}.`,
      );
    }
    // npm records the same manifest marker that the editor uses after install.
    if (locked.engines?.lumine == null) continue;

    const spec = dependencies[dependency];
    const pin = typeof spec === "string" && corePinPattern.exec(spec);
    if (!pin || pin[1] !== dependency) {
      throw new Error(
        `${dependency} must use its own immutable Lumine Git pin.`,
      );
    }
    const [, , bundledSha] = pin;
    const origin = normalizeRepositoryOrigin(spec);
    if (
      typeof locked.resolved !== "string" ||
      !locked.resolved.endsWith(`#${bundledSha}`) ||
      normalizeRepositoryOrigin(locked.resolved) !== origin
    ) {
      throw new Error(
        `Core package-lock.json does not resolve ${dependency} to ${spec}.`,
      );
    }
    bundled.push({ name: dependency, bundledSha, origin });
  }
  return bundled;
}

function buildPinReport(bundled, entries) {
  const catalog = new Map(
    entries.map((entry) => [
      normalizeRepositoryOrigin(
        typeof entry === "string" ? entry : entry.source,
      ),
      entry,
    ]),
  );
  let catalogOnlyCount = catalog.size;
  const packages = bundled.map(({ name, bundledSha, origin }) => {
    const entry = catalog.get(origin);
    if (entry !== undefined) catalogOnlyCount--;
    if (entry?.metadata && entry.metadata.name !== name) {
      throw new Error(
        `Catalog source ${entry.source} resolves to ${entry.metadata.name}, expected ${name}.`,
      );
    }

    const resolvedSha = entry?.resolvedSha ?? null;
    let status;
    if (entry === undefined) status = "missing";
    else if (typeof entry === "string") status = "source-only";
    else status = bundledSha === resolvedSha ? "same" : "different";
    return {
      name,
      bundledSha,
      resolvedSha,
      source: typeof entry === "string" ? entry : (entry?.source ?? null),
      selectedRef: entry?.selectedRef ?? null,
      status,
    };
  });
  return { bundled: packages, catalogOnlyCount };
}

function main(args) {
  if (args.length !== 1) {
    throw new Error(
      "Usage: npm run report:pins -- <path/to/lumine/package.json>",
    );
  }
  const bundled = readBundledPins(path.resolve(args[0]));
  const entries = parseCatalog(fs.readFileSync(catalogPath, "utf8"));
  process.stdout.write(
    `${JSON.stringify(buildPinReport(bundled, entries), null, 2)}\n`,
  );
}

if (require.main === module) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  }
}

module.exports = { buildPinReport, readBundledPins };
