import childProcess from "node:child_process";
import { EventEmitter } from "node:events";
import { writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { PassThrough } from "node:stream";
// Load platform-specific dependencies before simulating another OS.
import "vitest/config";

const mode = process.env.FENRIR_FIXTURE_MODE;
const calls = [];
const record = () =>
  writeFileSync(
    join(process.env.FENRIR_FIXTURE_STATE, "kill-attempts.json"),
    JSON.stringify(calls),
  );
record();

const child = Object.assign(new EventEmitter(), {
  pid: 4242,
  exitCode: null,
  signalCode: null,
  connected: false,
  stdout: new PassThrough(),
  stderr: new PassThrough(),
  unref() {
    return this;
  },
});
Object.defineProperty(process, "platform", {
  value: mode.startsWith("win") ? "win32" : "linux",
});
const exited = () => {
  child.exitCode = 0;
  child.emit("exit", 0, null);
};

childProcess.spawn = () => {
  setImmediate(() => {
    if (mode === "win-signaled") {
      child.signalCode = "SIGTERM";
      child.emit("exit", null, "SIGTERM");
    } else if (mode !== "win-living" && mode !== "win-exits-during-kill") {
      exited();
    }
    // Emit internally: Windows cannot send SIGTERM to another Node process.
    process.emit("SIGTERM");
  });
  return child;
};
childProcess.execFile = (command, args, _options, callback) => {
  calls.push({ command, args });
  record();
  setImmediate(() => {
    if (mode === "win-exits-during-kill") exited();
    callback(new Error("simulated taskkill failure"));
  });
};
process.kill = (pid, signal) => {
  calls.push({ command: "kill", args: [pid, signal] });
  record();
  if (mode === "posix-missing")
    throw Object.assign(new Error("missing process group"), {
      code: "ESRCH",
    });
  return true;
};
syncBuiltinESMExports();
