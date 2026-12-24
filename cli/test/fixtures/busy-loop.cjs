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

const parentPid = process.ppid;
const deadline = Date.now() + durationMs;
let nextParentCheck = Date.now() + 1000;
while (true) {
  const now = Date.now();
  if (now >= deadline) process.exit(0);
  if (now < nextParentCheck) continue;
  nextParentCheck = now + 1000;
  try {
    process.kill(parentPid, 0);
  } catch {
    process.exit(0);
  }
}
