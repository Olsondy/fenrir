import { appendFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { startBoardServer } from "./server.js";

interface BoardTask {
  root: string;
  commonDir: string;
  port?: number;
  idleMs?: number;
}

process.once("message", (task: BoardTask) => {
  void (async () => {
    const log = join(task.commonDir, "fenrir-board.log");
    let warnings = Promise.resolve();
    try {
      await writeFile(log, "");
      const server = await startBoardServer({
        root: task.root,
        ...(task.idleMs === undefined ? {} : { idleMs: task.idleMs }),
        ...(task.port === undefined ? {} : { port: task.port }),
        startedBy: "auto",
        onIdle: () => {
          void warnings.then(() => process.exit(0));
        },
        onWarning: (message) => {
          warnings = warnings
            .then(() => appendFile(log, `${message}\n`))
            .catch((error: unknown) => {
              process.stderr.write(
                `Cannot write board log: ${String(error)}\n`,
              );
            });
        },
      });
      const stop = () => {
        void server
          .close()
          .then(() => warnings)
          .then(
            () => process.exit(0),
            (error: unknown) => {
              process.stderr.write(`Cannot close board: ${String(error)}\n`);
              process.exit(1);
            },
          );
      };
      process.once("SIGTERM", stop);
      process.once("SIGINT", stop);
      process.send?.({ ready: true });
    } catch (error) {
      process.send?.({
        error: error instanceof Error ? error.message : String(error),
      });
      process.exitCode = 1;
    } finally {
      if (process.connected) process.disconnect();
    }
  })();
});
