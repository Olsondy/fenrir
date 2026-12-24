const rawDuration = process.argv[2];
if (!/^\d+$/.test(rawDuration ?? "")) {
  process.stderr.write("durationMs must be a positive integer\n");
  process.exit(1);
}
const durationMs = Number(rawDuration);
if (!Number.isSafeInteger(durationMs) || durationMs <= 0) {
  process.stderr.write("durationMs must be a positive integer\n");
  process.exit(1);
}

const rawParentPid = process.argv[3];
if (!/^\d+$/.test(rawParentPid ?? "")) {
  process.stderr.write("parentPid must be a positive integer\n");
  process.exit(1);
}
const parentPid = Number(rawParentPid);
if (!Number.isSafeInteger(parentPid) || parentPid <= 0) {
  process.stderr.write("parentPid must be a positive integer\n");
  process.exit(1);
}

const deadline = performance.now() + durationMs;
let nextParentCheck = performance.now() + 1000;
while (true) {
  const now = performance.now();
  if (now >= deadline) process.exit(0);
  if (now < nextParentCheck) continue;
  nextParentCheck = now + 1000;
  if (process.platform === "linux" && process.ppid !== parentPid) {
    process.exit(0);
  }
  try {
    process.kill(parentPid, 0);
  } catch {
    process.exit(0);
  }
}
