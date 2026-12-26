import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ensureBoard } from "../../src/board/auto.js";
import { withBoardLock } from "../../src/board/identity.js";
import { startBoardServer } from "../../src/board/server.js";
import { projectPaths } from "../../src/run/store.js";

process.once(
  "message",
  (task: { root: string; serve?: "auto" | "user"; build?: string }) => {
    void (async () => {
      try {
        await writeFile(join(task.root, "starter.pid"), String(process.pid));
        if (task.serve) {
          const startedBy = task.serve;
          const { commonDir } = await projectPaths(task.root);
          const server = await withBoardLock(commonDir, () =>
            startBoardServer({
              root: task.root,
              port: 0,
              startedBy,
              ...(task.build === undefined ? {} : { build: task.build }),
              tracker: null,
              listModels: null,
            }),
          );
          process.once("SIGTERM", () => {
            void server.close().then(() => process.exit(0));
          });
        } else {
          const line = await ensureBoard(task.root, "one", {
            opener: async () => {},
            reconnectMs: 1,
          });
          if (!line?.startsWith("Board: "))
            throw new Error(line ?? "Board skipped");
        }
        process.send?.({ ready: true });
      } catch (error) {
        process.send?.({ error: String(error) });
      } finally {
        if (process.connected) process.disconnect();
      }
    })();
  },
);
