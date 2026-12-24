const fs = require("node:fs/promises");
const { syncBuiltinESMExports } = require("node:module");
const { join } = require("node:path");

const [root, kind, phase, mode, deadPid] = process.argv.slice(2);
const lock = join(root, ".fenrir", "runs", `.${kind}.lock`);
const original = { link: fs.link, rm: fs.rm, writeFile: fs.writeFile };
const pause = async () => {
  process.send({ ready: true });
  await new Promise((resolve) => process.once("message", resolve));
};

fs.writeFile = async (file, ...args) => {
  if (phase === "before-write" && String(file).startsWith(`${lock}.`)) {
    // Stop after an empty candidate exists, before it contains its owner.
    await original.writeFile(file, "");
    await pause();
  }
  return original.writeFile(file, ...args);
};
fs.link = async (source, target) => {
  if (phase === "before-link" && target === lock) await pause();
  const result = await original.link(source, target);
  if (
    (phase === "after-link" && target === lock) ||
    (phase === "recovery-claim" && target.startsWith(`${lock}.recovery-`))
  )
    await pause();
  return result;
};
fs.rm = async (file, ...args) => {
  if (
    phase === "recovery-cleanup-failure" &&
    file.startsWith(`${lock}.recovery-`) &&
    file.endsWith(".tmp")
  )
    throw new Error("candidate cleanup failed");
  if (phase === "before-unlink" && file === lock) await pause();
  const result = await original.rm(file, ...args);
  if (phase === "after-unlink" && file === lock) await pause();
  return result;
};
syncBuiltinESMExports();

async function main() {
  const store = await import("../../src/run/store.ts");
  if (mode === "recover")
    await store.recoverSupervisorLocks(root, Number(deadPid));
  else {
    const take = kind === "state" ? store.withRunLock : store.withDispatchLock;
    await take(root, async () => {});
  }
  process.disconnect();
}

main().catch(async (error) => {
  if (phase === "recovery-cleanup-failure") await pause();
  process.send({ error: error.stack }, () => process.exit(1));
});
