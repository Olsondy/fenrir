import type {
  BoardTask,
  IssueRef,
  RunSummary,
  SpecDetail,
  SpecSummary,
  SubTicketSummary,
  TrackingBoard,
  TrackingCard,
  TrackingColumn,
} from "./types.js";

/** A spec's sub-issue, including children from other repositories. */
export interface SubIssueRef {
  number: number;
  title: string;
  url: string | null;
  state: "open" | "closed";
  spec: number;
  /** Graph data for the parent's card; absent in older tracking inputs. */
  task?: BoardTask;
}

export interface TrackingInput {
  runs: readonly RunSummary[];
  specs: readonly SpecSummary[];
  /** Root issues without sub-issues, open or closed in the last 30 days. */
  issues: readonly IssueRef[];
  subIssues: readonly SubIssueRef[];
  /** Board repository (`owner/name`), when the tracker knows it. */
  repo?: string | null;
}

/** All spec children; ids from other repositories are not `#N`. */
export function subIssuesOf(
  details: ReadonlyMap<number, SpecDetail>,
): SubIssueRef[] {
  return [...details].flatMap(([spec, detail]) =>
    detail.tasks.flatMap((task) =>
      task.ticket
        ? [
            {
              number: task.ticket.number,
              title: task.title,
              url: task.ticket.url || null,
              state:
                task.status === "done" || task.status === "dropped"
                  ? ("closed" as const)
                  : ("open" as const),
              spec,
              task,
            },
          ]
        : [],
    ),
  );
}

type Requirement = IssueRef | SpecSummary;

function repositoryOf(url: string | null): string | null {
  return (
    /^https:\/\/github\.com\/([^/]+\/[^/]+)\//
      .exec(url ?? "")?.[1]
      ?.toLowerCase() ?? null
  );
}

function specTickets(
  number: number,
  subIssues: readonly SubIssueRef[],
): SubTicketSummary[] {
  const children = subIssues
    .filter(
      (issue) => issue.spec === number && issue.task?.ticket?.group === null,
    )
    .sort((a, b) => (a.task?.order ?? 0) - (b.task?.order ?? 0));
  const ids = new Set(children.map((issue) => issue.task?.id));
  return children.flatMap((issue) => {
    const task = issue.task;
    if (!task) return [];
    return [
      {
        id: task.id,
        number: issue.number,
        url: issue.url?.startsWith("https://github.com/") ? issue.url : null,
        title: task.title,
        status: task.status,
        after: task.after.filter((id) => ids.has(id)),
        lane: null,
      },
    ];
  });
}

function newestFirst(a: string | null, b: string | null): number {
  if (a === b) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return b.localeCompare(a);
}

function linkedNumbers(
  run: RunSummary,
  requirements: readonly Requirement[],
): number[] {
  const numbers = run.issues.length
    ? run.issues
    : requirements
        .filter((requirement) =>
          requirement.prs.some(
            (pr) =>
              pr.state !== "closed" &&
              pr.head_ref !== null &&
              run.branches.includes(pr.head_ref),
          ),
        )
        .map((requirement) => requirement.number);
  return [...new Set(numbers)].sort((a, b) => a - b);
}

function linkRuns(input: TrackingInput): number[][] {
  const requirements = [...input.issues, ...input.specs];
  const links = input.runs.map((run) => linkedNumbers(run, requirements));
  const owners = new Map<number, number>();
  for (const [index, run] of input.runs.entries()) {
    for (const number of links[index] ?? []) {
      const owner = owners.get(number);
      const previous = owner === undefined ? undefined : input.runs[owner];
      if (!previous || newestFirst(run.updated_at, previous.updated_at) < 0) {
        owners.set(number, index);
      }
    }
  }
  return links.map((numbers, index) =>
    numbers.filter((number) => owners.get(number) === index),
  );
}

function cardIssue(
  number: number,
  requirement: Requirement | SubIssueRef | undefined,
): TrackingCard["issues"][number] {
  return {
    number,
    title: requirement?.title ?? null,
    url: requirement?.url ?? null,
    state: requirement?.state ?? null,
  };
}

function runColumn(
  run: RunSummary,
  issues: TrackingCard["issues"],
): TrackingColumn {
  if (
    run.status === "done" ||
    (issues.length > 0 && issues.every((issue) => issue.state === "closed"))
  ) {
    return "done";
  }
  switch (run.phase) {
    case "build":
    case "review":
      return run.phase;
    case "ci":
    case "merge":
      return "ship";
    default:
      return "plan";
  }
}

function runCard(
  run: RunSummary,
  numbers: readonly number[],
  requirements: ReadonlyMap<number, Requirement>,
  specs: ReadonlyMap<number, SpecSummary>,
  subIssues: ReadonlyMap<number, SubIssueRef>,
  allSubIssues: readonly SubIssueRef[],
): TrackingCard {
  const issues = numbers.map((number) =>
    cardIssue(number, requirements.get(number) ?? subIssues.get(number)),
  );
  const column = runColumn(run, issues);
  const waiting = column !== "done" && run.status === "waiting-user";
  // The spec itself, else the spec a worked-on sub-issue belongs to.
  const spec =
    numbers
      .flatMap((number) => {
        const parent = subIssues.get(number)?.spec;
        return (
          specs.get(number) ??
          (parent === undefined ? undefined : specs.get(parent)) ??
          []
        );
      })
      .at(0) ?? null;
  return {
    key: `run:${run.id}`,
    column,
    title:
      run.title ??
      issues.find((issue) => issue.title)?.title ??
      run.requirement_title ??
      run.id,
    waiting,
    // A card that is not waiting lists nothing to wait for.
    waiting_items: waiting ? run.waiting.map((item) => ({ ...item })) : [],
    labels: [],
    issues,
    run,
    spec,
    sub_tickets: run.sub_tickets.length
      ? run.sub_tickets
      : spec && numbers.includes(spec.number)
        ? specTickets(spec.number, allSubIssues)
        : [],
    updated_at: run.updated_at,
  };
}

// Plan, build, review and ship hold fenrir runs only: an issue without a run
// waits in todo whatever its sub-issues' labels say.
function requirementCard(
  requirement: Requirement,
  subIssues: readonly SubIssueRef[],
): TrackingCard {
  const spec = "status" in requirement ? requirement : null;
  const column = requirement.state === "closed" ? "done" : "todo";
  const waiting = column !== "done" && (spec?.waiting.length ?? 0) > 0;
  return {
    key: `${spec ? "spec" : "issue"}:${requirement.number}`,
    column,
    title: requirement.title,
    waiting,
    waiting_items:
      waiting && spec ? spec.waiting.map((item) => ({ ...item })) : [],
    labels:
      column === "todo"
        ? requirement.labels.map((label) => ({ ...label }))
        : [],
    issues: [cardIssue(requirement.number, requirement)],
    run: null,
    spec,
    sub_tickets: spec ? specTickets(spec.number, subIssues) : [],
    updated_at:
      requirement.state === "closed"
        ? requirement.closed_at
        : requirement.updated_at,
  };
}

function compareCards(a: TrackingCard, b: TrackingCard): number {
  return (
    Number(b.waiting) - Number(a.waiting) ||
    newestFirst(a.updated_at, b.updated_at) ||
    a.key.localeCompare(b.key)
  );
}

/** Requirements by column for the tracking board. Pure: the same input gives the same board. */
export function buildTrackingBoard(input: TrackingInput): TrackingBoard {
  const board: TrackingBoard = {
    counts: { todo: 0, in_progress: 0, waiting: 0, done: 0 },
    columns: { todo: [], plan: [], build: [], review: [], ship: [], done: [] },
  };
  const links = linkRuns(input);
  const linked = new Set(links.flat());
  const specs = new Map(input.specs.map((spec) => [spec.number, spec]));
  const requirements = new Map<number, Requirement>(
    [...input.specs, ...input.issues].map((issue) => [issue.number, issue]),
  );
  const subIssues = new Map(
    input.subIssues
      .filter((issue) => !issue.task || issue.task.id === `#${issue.number}`)
      .map((issue) => [issue.number, issue]),
  );
  const recorded = input.runs.flatMap((run) => run.sub_tickets);
  const repository =
    input.repo?.toLowerCase() ??
    [...requirements.values()]
      .map((issue) => repositoryOf(issue.url))
      .find((repo) => repo !== null) ??
    null;
  const cards = [
    ...input.runs.map((run, index) =>
      runCard(
        run,
        links[index] ?? [],
        requirements,
        specs,
        subIssues,
        input.subIssues,
      ),
    ),
    ...[...input.specs, ...input.issues]
      .filter(
        (issue) =>
          !linked.has(issue.number) &&
          !recorded.some(
            (ticket) =>
              ticket.number === issue.number &&
              (!repository ||
                !repositoryOf(ticket.url) ||
                repositoryOf(ticket.url) === repository),
          ),
      )
      .map((issue) => requirementCard(issue, input.subIssues)),
  ];
  for (const card of cards) {
    board.columns[card.column].push(card);
    if (card.waiting) board.counts.waiting++;
    if (card.column === "todo" || card.column === "done") {
      board.counts[card.column]++;
    } else {
      board.counts.in_progress++;
    }
  }
  for (const column of Object.values(board.columns)) column.sort(compareCards);
  // Cards expose run/spec data too; no nested arrays may alias the input.
  return structuredClone(board);
}
