"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { createSnapshot, parseCatalog } = require("../catalog");
const { buildPinReport, readBundledPins } = require("../report-pins");

const BUNDLED_SHA = "a".repeat(40);
const TAG_SHA = "b".repeat(40);
const HEAD_SHA = "c".repeat(40);

function pin(name, sha = BUNDLED_SHA) {
  return `github:lumine-code/${name}#${sha}`;
}

function core(t, dependencies, locked, lockDependencies = dependencies) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "catalog-pin-test-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const manifestPath = path.join(root, "package.json");
  const identity = { name: "lumine", version: "1.0.0" };
  fs.writeFileSync(manifestPath, JSON.stringify({ ...identity, dependencies }));
  fs.writeFileSync(
    path.join(root, "package-lock.json"),
    JSON.stringify({
      lockfileVersion: 3,
      packages: {
        "": { ...identity, dependencies: lockDependencies },
        ...Object.fromEntries(
          Object.entries(locked).map(([name, entry]) => [
            `node_modules/${name}`,
            entry,
          ]),
        ),
      },
    }),
  );
  return manifestPath;
}

function lockedPackage(name, sha = BUNDLED_SHA) {
  return {
    version: "1.0.0",
    resolved: `git+ssh://git@github.com/lumine-code/${name}.git#${sha}`,
    engines: { lumine: "^1.0.0" },
  };
}

function snapshot(name, source, repository = `lumine-code/${name}`) {
  return createSnapshot({
    source,
    refOutput: `${HEAD_SHA}\tHEAD\n${TAG_SHA}\trefs/tags/v1.0.0`,
    manifest: {
      name,
      version: "1.0.0",
      engines: { lumine: "^1.0.0" },
      repository: `https://github.com/${repository}`,
    },
  });
}

test("reports the exact bundle and selection independently and counts catalog-only sources", (t) => {
  const names = ["source-only", "drift", "matching", "missing"];
  const manifestPath = core(
    t,
    {
      ...Object.fromEntries(names.map((name) => [name, pin(name)])),
      "@lumine-code/library": pin("library"),
      "registry-helper": "1.0.0",
    },
    {
      ...Object.fromEntries(names.map((name) => [name, lockedPackage(name)])),
      "@lumine-code/library": { version: "1.0.0", engines: { node: ">=24" } },
      "registry-helper": { version: "1.0.0" },
    },
  );
  const matchingSource = `https://github.com/LUMINE-CODE/matching.git#commit:${BUNDLED_SHA}`;
  const entries = parseCatalog(
    JSON.stringify([
      snapshot("matching", matchingSource),
      snapshot("optional", "lumine-code/optional"),
      snapshot("missing", "another-org/missing", "another-org/missing"),
      "lumine-code/source-only~master",
      snapshot("drift", "lumine-code/drift@v1.0.0"),
    ]),
  );

  assert.deepEqual(buildPinReport(readBundledPins(manifestPath), entries), {
    bundled: [
      {
        name: "drift",
        bundledSha: BUNDLED_SHA,
        resolvedSha: TAG_SHA,
        source: "lumine-code/drift@v1.0.0",
        selectedRef: { type: "tag", value: "v1.0.0" },
        status: "different",
      },
      {
        name: "matching",
        bundledSha: BUNDLED_SHA,
        resolvedSha: BUNDLED_SHA,
        source: matchingSource,
        selectedRef: { type: "commit", value: BUNDLED_SHA },
        status: "same",
      },
      {
        name: "missing",
        bundledSha: BUNDLED_SHA,
        resolvedSha: null,
        source: null,
        selectedRef: null,
        status: "missing",
      },
      {
        name: "source-only",
        bundledSha: BUNDLED_SHA,
        resolvedSha: null,
        source: "lumine-code/source-only~master",
        selectedRef: null,
        status: "source-only",
      },
    ],
    catalogOnlyCount: 2,
  });
});

test("rejects an incomplete lock instead of silently omitting dependencies", (t) => {
  const manifestPath = core(t, { bundled: pin("bundled") }, {});
  assert.throws(
    () => readBundledPins(manifestPath),
    /missing the direct dependency bundled/,
  );
});

test("requires the lock root and resolved Git source to match the explicit Core manifest", (t) => {
  const dependencies = { bundled: pin("bundled") };
  const staleManifest = core(
    t,
    dependencies,
    { bundled: lockedPackage("bundled", HEAD_SHA) },
    { bundled: pin("bundled", HEAD_SHA) },
  );
  assert.throws(
    () => readBundledPins(staleManifest),
    /lock matching package.json/,
  );

  for (const locked of [
    lockedPackage("bundled", HEAD_SHA),
    lockedPackage("different"),
  ]) {
    const staleResolution = core(t, dependencies, { bundled: locked });
    assert.throws(
      () => readBundledPins(staleResolution),
      /does not resolve bundled to/,
    );
  }
});

test("rejects moving refs and pins to another repository for a bundled package", (t) => {
  for (const spec of ["github:lumine-code/bundled#master", pin("different")]) {
    const manifestPath = core(
      t,
      { bundled: spec },
      { bundled: lockedPackage("bundled") },
    );
    assert.throws(
      () => readBundledPins(manifestPath),
      /bundled must use its own immutable Lumine Git pin/,
    );
  }
});

test("rejects a resolved entry whose package name contradicts its bundled repository", (t) => {
  const manifestPath = core(
    t,
    { bundled: pin("bundled") },
    { bundled: lockedPackage("bundled") },
  );
  const entry = snapshot(
    "unexpected",
    "lumine-code/bundled",
    "lumine-code/bundled",
  );
  assert.throws(
    () => buildPinReport(readBundledPins(manifestPath), [entry]),
    /lumine-code\/bundled resolves to unexpected, expected bundled/,
  );
});
