import type { RunEvent, TaskStatus, TaskVerdict } from "./schema.js";

export interface TaskAttempt {
  agent: string;
  attempt: number;
  status: "running" | "succeeded" | "failed";
}

export interface Task {
  branch: string | null;
  issue: { number: number; url: string } | null;
  id: string;
  title: string;
  owner: string;
  after: string[];
  status: TaskStatus;
  note: string | null;
  ref: string | null;
  attempts: TaskAttempt[];
  verdict: TaskVerdict | null;
  created_at: string;
  updated_at: string;
}

/** `planned` and `ready` are derived from dependencies, never stored as-is. */
function withDependencies(tasks: Map<string, Task>): Task[] {
  return [...tasks.values()].map((task) => {
    if (task.status !== "planned" && task.status !== "ready") return task;
    const ready = task.after.every((id) => tasks.get(id)?.status === "done");
    return { ...task, status: ready ? "ready" : "planned" };
  });
}

/**
 * Current state of every task in a run, computed from its event log. An agent
 * exit moves its task to `checking`: only the host accepts or rejects work.
 */
export function reduceTasks(events: readonly RunEvent[]): Task[] {
  const tasks = new Map<string, Task>();
  const owners = new Map<string, string>();
  const update = (id: string, at: string, change: (task: Task) => Task) => {
    const task = tasks.get(id);
    if (task) tasks.set(id, { ...change(task), updated_at: at });
  };
  for (const event of events) {
    switch (event.type) {
      case "task.added":
        if (!tasks.has(event.task)) {
          tasks.set(event.task, {
            branch: event.branch ?? null,
            issue: null,
            id: event.task,
            title: event.title,
            owner: event.owner,
            after: [...event.after],
            status: "planned",
            note: null,
            ref: null,
            attempts: [],
            verdict: null,
            created_at: event.at,
            updated_at: event.at,
          });
        }
        break;
      case "task.issue":
        update(event.task, event.at, (task) => ({
          ...task,
          issue: { number: event.issue, url: event.url },
        }));
        break;
      case "task.status":
        update(event.task, event.at, (task) => ({
          ...task,
          status: event.status,
          verdict: event.verdict ?? task.verdict,
          note: event.note ?? null,
          ref: event.ref ?? task.ref,
        }));
        break;
      case "agent.dispatched":
        if (event.task === null || !tasks.has(event.task)) break;
        owners.set(`${event.agent}#${event.attempt}`, event.task);
        update(event.task, event.at, (task) => ({
          ...task,
          status: "running",
          verdict: null,
          note: null,
          attempts: [
            ...task.attempts,
            { agent: event.agent, attempt: event.attempt, status: "running" },
          ],
        }));
        break;
      case "agent.exited": {
        const id = owners.get(`${event.agent}#${event.attempt}`);
        if (!id) break;
        update(id, event.at, (task) => ({
          ...task,
          // A late exit never overrides the host's decision on the task.
          status: task.status === "running" ? "checking" : task.status,
          attempts: task.attempts.map((entry) =>
            entry.agent === event.agent && entry.attempt === event.attempt
              ? { ...entry, status: event.status }
              : entry,
          ),
        }));
        break;
      }
      default:
        break;
    }
  }
  return withDependencies(tasks);
}
