import { readFileSync } from "node:fs";
const read = path => readFileSync(new URL("../" + path, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const pkg = JSON.parse(read("package.json"));
const lock = JSON.parse(read("package-lock.json"));
const cargoVersion = section => section?.match(/^version\s*=\s*"([^"]+)"/m)?.[1];
const crate = read("src-tauri/Cargo.lock").split("[[package]]")
  .find(section => section.includes('\nname = "' + pkg.name + '"\n'));
const versions = {
  "package-lock.json": lock.version,
  "package-lock.json root": lock.packages[""].version,
  "tauri.conf.json": JSON.parse(read("src-tauri/tauri.conf.json")).version,
  "Cargo.toml": cargoVersion(read("src-tauri/Cargo.toml").split("[package]")[1]?.split("\n[")[0]),
  "Cargo.lock": cargoVersion(crate),
};
for (const [file, version] of Object.entries(versions)) {
  if (version !== pkg.version) throw new Error(file + " must match package.json " + pkg.version);
}
if (process.env.GITHUB_REF_TYPE === "tag" && process.env.GITHUB_REF_NAME !== "v" + pkg.version) {
  throw new Error("Expected release tag v" + pkg.version);
}
console.log("Verified version " + pkg.version);
