// Appends activity events from a separate process: `append-events.ts <root> <run> <writer> <count>`.
import { appendEvent } from "../../src/events/log.js";

const [root = "", run = "", writer = "", count = "0"] = process.argv.slice(2);
for (let index = 0; index < Number(count); index += 1) {
  await appendEvent(root, run, {
    source: "agent",
    type: "agent.activity",
    agent: `agent-${writer}`,
    attempt: 1,
    kind: "message",
    summary: `${writer}:${index}`,
    // Large enough that a torn write would be visible as a broken line.
    detail: `${writer}:${index}:`.padEnd(3000, "x"),
  });
}
