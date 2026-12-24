import os from "node:os";
import { startBusyLoops } from "./busy.js";

export default async function setup(): Promise<() => Promise<void>> {
  const loops = startBusyLoops(os.availableParallelism(), 240_000);
  return loops.stop;
}
