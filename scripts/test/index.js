'use strict';
// Entry point so that `node --test scripts/test/` works: recent Node versions treat a directory
// argument as a module path instead of searching it for test files, and resolve it to index.js.
// This file loads every *.test.mjs in this folder into the same test run.
const { readdirSync } = require('node:fs');
const { join } = require('node:path');
const { pathToFileURL } = require('node:url');

(async () => {
  const files = readdirSync(__dirname)
    .filter((name) => name.endsWith('.test.mjs'))
    .sort();
  for (const file of files) {
    await import(pathToFileURL(join(__dirname, file)).href);
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
