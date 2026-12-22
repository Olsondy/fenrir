import { beat } from "./state.js";
import { Supervisor, type SupervisorTask } from "./supervisor.js";

process.once("message", (task: SupervisorTask) => {
  void (async () => {
    try {
      // The first beat comes before "ready": whoever started this sees it alive.
      await beat(task.root, task.run);
      process.send?.({ ready: true });
    } catch (error) {
      process.send?.({
        error: error instanceof Error ? error.message : String(error),
      });
      process.exitCode = 1;
      return;
    } finally {
      if (process.connected) process.disconnect();
    }
    await new Supervisor(task).supervise();
  })();
});
