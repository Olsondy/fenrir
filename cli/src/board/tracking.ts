import type {
  IssueRef,
  RunSummary,
  SpecSummary,
  TrackingBoard,
  TrackingCard,
  TrackingColumn,
} from "./types.js";

export interface TrackingInput {
  runs: readonly RunSummary[];
  specs: readonly SpecSummary[];
  /** Root issues without sub-issues, open or closed in the last 30 days. */
  issues: readonly IssueRef[];
}

type Requirement = IssueRef | SpecSummary;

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
  requirement: Requirement | undefined,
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
): TrackingCard {
  const issues = numbers.map((number) =>
    cardIssue(number, requirements.get(number)),
  );
  const column = runColumn(run, issues);
  const waiting = column !== "done" && run.status === "waiting-user";
  return {
    key: `run:${run.id}`,
    column,
    title: run.title ?? issues.find((issue) => issue.title)?.title ?? run.id,
    waiting,
    // A card that is not waiting lists nothing to wait for.
    waiting_items: waiting ? run.waiting.map((item) => ({ ...item })) : [],
    issues,
    run,
    spec: numbers.flatMap((number) => specs.get(number) ?? []).at(0) ?? null,
    updated_at: run.updated_at,
  };
}

function requirementCard(requirement: Requirement): TrackingCard {
  const spec = "status" in requirement ? requirement : null;
  const column =
    requirement.state === "closed"
      ? "done"
      : spec && spec.status !== "idle"
        ? "build"
        : "todo";
  const waiting = column !== "done" && (spec?.waiting.length ?? 0) > 0;
  return {
    key: `${spec ? "spec" : "issue"}:${requirement.number}`,
    column,
    title: requirement.title,
    waiting,
    waiting_items:
      waiting && spec ? spec.waiting.map((item) => ({ ...item })) : [],
    issues: [cardIssue(requirement.number, requirement)],
    run: null,
    spec,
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
  const cards = [
    ...input.runs.map((run, index) =>
      runCard(run, links[index] ?? [], requirements, specs),
    ),
    ...[...input.specs, ...input.issues]
      .filter((issue) => !linked.has(issue.number))
      .map(requirementCard),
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
  return board;
}
