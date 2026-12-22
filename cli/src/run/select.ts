import { samePath } from "./paths.js";
import { validateId } from "./store.js";

/** Set for a managed host and everything it starts: the run it belongs to, and that run's project. */
export const RUN_ENV = "FENRIR_RUN";
export const PROJECT_ENV = "FENRIR_PROJECT";

/**
 * The run a command writes to. It is always named: falling back to the last
 * used run would let one run's records land in another. Inside a managed host
 * only its own run is accepted.
 */
export function selectRun(
  root: string,
  run: string | undefined,
  env: NodeJS.ProcessEnv = process.env,
): string {
  if (!run) throw new Error("Pass --run <id> to name the run.");
  const id = validateId(run);
  const own = env[RUN_ENV];
  const project = env[PROJECT_ENV];
  if (own && project && samePath(project, root) && own !== id) {
    throw new Error(
      `This session is the host of run "${own}" and cannot write to run "${id}". Pass --run ${own}.`,
    );
  }
  return id;
}
