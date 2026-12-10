import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { zipSync } from "fflate";

const root = fileURLToPath(new URL("../", import.meta.url));
const manifest = JSON.parse(await readFile(join(root, "module.json"), "utf8"));
const pkg = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
if (pkg.name !== manifest.id || pkg.version !== manifest.version) {
  throw new Error("package.json and module.json must use the same release ID and version");
}

async function listFiles(directory) {
  const entries = await readdir(join(root, directory), { withFileTypes: true });
  return (await Promise.all(entries.map(entry => {
    const path = `${directory}/${entry.name}`;
    return entry.isDirectory() ? listFiles(path) : path;
  }))).flat();
}

const paths = new Set([
  "module.json", "LICENSE", "README.md", "docs/corruption.md", "docs/resting.md",
  ...await listFiles("dist"),
  ...manifest.esmodules,
  ...(manifest.styles ?? []),
  ...manifest.languages.map(language => language.path),
]);
const files = Object.fromEntries(await Promise.all(
  [...paths].sort().map(async path => [path, await readFile(join(root, path))]),
));

const output = `release/${manifest.id}-${manifest.version}.zip`;
await mkdir(join(root, "release"), { recursive: true });
await writeFile(join(root, output), zipSync(files, { mtime: new Date(1980, 0, 1) }));
console.log(`Created ${output}`);
