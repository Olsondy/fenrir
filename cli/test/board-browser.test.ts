import { ChildProcess, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { openBrowser } from "../src/board/auto.js";
import { renderBoardPage } from "../src/board/page.js";
import { startBoardServer } from "../src/board/server.js";
import type {
  AgentLane,
  BoardOverview,
  BoardSnapshot,
  BoardTask,
  RunDetail,
  RunLaneSummary,
  RunSummary,
  SpecDetail,
  SpecSummary,
  SubTicketSummary,
  TaskCounts,
  TrackingCard,
  TrackingColumn,
} from "../src/board/types.js";
import { formatEvent } from "../src/events/log.js";
import { createRepoTemplate } from "./helpers/git-repo.js";
import { within } from "./helpers/timing.js";

vi.mock("node:child_process", async (original) => ({
  ...(await original<typeof import("node:child_process")>()),
  spawn: vi.fn(),
}));
const platform = Object.getOwnPropertyDescriptor(process, "platform");
afterEach(() => {
  if (platform) Object.defineProperty(process, "platform", platform);
  vi.resetAllMocks();
});
describe("browser opener", () => {
  it.each([
    [
      "win32",
      "rundll32",
      ["url.dll,FileProtocolHandler", "http://127.0.0.1:4317/#run=one"],
    ],
    ["darwin", "open", ["http://127.0.0.1:4317/#run=one"]],
    ["linux", "xdg-open", ["http://127.0.0.1:4317/#run=one"]],
  ])(
    "opens on %s without a shell or a visible window",
    async (os, command, args) => {
      Object.defineProperty(process, "platform", { value: os });
      const child = Object.assign(new ChildProcess(), { unref: vi.fn() });
      vi.mocked(spawn).mockImplementationOnce(
        () => child as ReturnType<typeof spawn>,
      );
      const result = openBrowser("http://127.0.0.1:4317/#run=one");
      child.emit("spawn");
      await result;
      expect(spawn).toHaveBeenCalledWith(command, args, {
        shell: false,
        windowsHide: true,
        detached: true,
        stdio: "ignore",
      });
      expect(child.unref).toHaveBeenCalledOnce();
    },
  );
  it("reports a spawn error", async () => {
    const child = Object.assign(new ChildProcess(), { unref: vi.fn() });
    vi.mocked(spawn).mockImplementationOnce(
      () => child as ReturnType<typeof spawn>,
    );
    const result = openBrowser("http://127.0.0.1:4317/");
    const assertion = expect(result).rejects.toThrow("opener missing");
    child.emit("error", new Error("opener missing"));
    await assertion;
  });
});

// ---------- the page, rendered by an installed browser ----------

/** Chrome, Edge or Chromium where their installers put them; the CI machines have one. */
function findBrowser(): string | undefined {
  const env = process.env;
  const places =
    process.platform === "win32"
      ? [env.PROGRAMFILES, env["PROGRAMFILES(X86)"], env.LOCALAPPDATA]
          .filter((root) => root !== undefined)
          .flatMap((root) => [
            join(root, "Google", "Chrome", "Application", "chrome.exe"),
            join(root, "Microsoft", "Edge", "Application", "msedge.exe"),
          ])
      : process.platform === "darwin"
        ? [
            "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
            "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
          ]
        : [
            "google-chrome",
            "google-chrome-stable",
            "microsoft-edge",
            "chromium",
            "chromium-browser",
          ].map((name) => join("/usr/bin", name));
  return places.find((path) => existsSync(path));
}

type Rect = { left: number; top: number; right: number; bottom: number };
/** One tab of a headless browser with a profile of its own, driven over the DevTools protocol. */
class Tab {
  #next = 0;
  #open = new Map<
    number,
    { resolve: (value: never) => void; reject: (error: Error) => void }
  >();
  #session: string | undefined;
  #script: string | undefined;
  #files = 0;
  private constructor(
    private readonly child: ChildProcess,
    private readonly socket: WebSocket,
    private readonly directory: string,
  ) {
    socket.addEventListener("message", (event) => {
      const message = JSON.parse(String(event.data)) as {
        id?: number;
        result?: never;
        error?: { message: string };
      };
      const call = this.#open.get(message.id ?? 0);
      if (!call) return;
      this.#open.delete(message.id ?? 0);
      if (message.error) call.reject(new Error(message.error.message));
      else call.resolve(message.result as never);
    });
    socket.addEventListener("close", () => {
      for (const call of this.#open.values())
        call.reject(new Error("The browser closed the connection."));
      this.#open.clear();
    });
  }
  /** A browser on a busy machine can refuse the first connection. */
  static async #connect(address: string): Promise<WebSocket> {
    const deadline = Date.now() + within(0.3);
    for (;;) {
      const socket = new WebSocket(address);
      const opened = await new Promise<boolean>((resolve) => {
        socket.addEventListener("open", () => resolve(true), { once: true });
        socket.addEventListener("error", () => resolve(false), { once: true });
      });
      if (opened) return socket;
      if (Date.now() > deadline)
        throw new Error(`The browser refuses connections at ${address}`);
      await new Promise((done) => setTimeout(done, 100));
    }
  }
  static async start(browser: string): Promise<Tab> {
    const directory = await mkdtemp(join(tmpdir(), "fenrir-board-page-"));
    // The mock above is for the opener; this one has to start.
    const { spawn: start } =
      await vi.importActual<typeof import("node:child_process")>(
        "node:child_process",
      );
    const child = start(
      browser,
      [
        "--headless=new",
        "--remote-debugging-port=0",
        `--user-data-dir=${join(directory, "profile")}`,
        "--no-first-run",
        "--no-default-browser-check",
        "--disable-background-networking",
        "--disable-component-update",
        "--disable-extensions",
        "--disable-sync",
        "about:blank",
      ],
      { stdio: ["ignore", "ignore", "pipe"], windowsHide: true },
    );
    const address = await new Promise<string>((resolve, reject) => {
      let output = "";
      child.stderr.on("data", (chunk: Buffer) => {
        output += chunk.toString();
        // Up to the end of the line: a chunk can stop in the middle of the address.
        const found = /DevTools listening on (ws:\S+)\s/.exec(output)?.[1];
        if (found) resolve(found);
      });
      child.once("error", reject);
      child.once("exit", (code) =>
        reject(new Error(`The browser ended with ${code}: ${output}`)),
      );
    });
    const socket = await Tab.#connect(address).catch((error) => {
      // Nobody else knows this browser yet; without a tab it would run on.
      child.kill();
      throw error;
    });
    const tab = new Tab(child, socket, directory);
    const { targetId } = await tab.send<{ targetId: string }>(
      "Target.createTarget",
      { url: "about:blank" },
    );
    const { sessionId } = await tab.send<{ sessionId: string }>(
      "Target.attachToTarget",
      { targetId, flatten: true },
    );
    tab.#session = sessionId;
    await tab.send("Page.enable");
    return tab;
  }
  async stop(): Promise<void> {
    const ended = new Promise((resolve) => this.child.once("exit", resolve));
    this.#session = undefined;
    // The answer can be lost with the connection; the exit is what counts.
    this.send("Browser.close").catch(() => undefined);
    await ended;
    await rm(this.directory, {
      recursive: true,
      force: true,
      // Windows frees the profile's files a moment after the exit.
      maxRetries: 20,
    });
  }
  send<T = unknown>(method: string, params: object = {}): Promise<T> {
    const id = ++this.#next;
    return new Promise<T>((resolve, reject) => {
      this.#open.set(id, { resolve, reject });
      this.socket.send(
        JSON.stringify({ id, method, params, sessionId: this.#session }),
      );
    });
  }
  async run<T>(expression: string): Promise<T> {
    const { result, exceptionDetails } = await this.send<{
      result: { value: T };
      exceptionDetails?: { exception?: { description?: string } };
    }>("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (exceptionDetails)
      throw new Error(exceptionDetails.exception?.description ?? expression);
    return result.value;
  }
  async until(expression: string): Promise<void> {
    const deadline = Date.now() + within(0.3);
    while (!(await this.run<boolean>(`Boolean(${expression})`))) {
      if (Date.now() > deadline) throw new Error(`Never true: ${expression}`);
      await this.run("new Promise((done) => setTimeout(done, 20))");
    }
  }
  /** Opens the page with embedded data, or, without any, as the live board with `push` for updates. */
  async open(
    snapshot: BoardSnapshot | null,
    options: { hash?: string; width?: number; height?: number } = {},
  ): Promise<void> {
    const { hash = "", width = 1400, height = 900 } = options;
    await this.send("Emulation.setDeviceMetricsOverride", {
      width,
      height,
      deviceScaleFactor: 1,
      mobile: false,
    });
    // Still pictures: nothing moves between two of them.
    await this.send("Emulation.setEmulatedMedia", {
      features: [{ name: "prefers-reduced-motion", value: "reduce" }],
    });
    if (this.#script)
      await this.send("Page.removeScriptToEvaluateOnNewDocument", {
        identifier: this.#script,
      });
    const { identifier } = await this.send<{ identifier: string }>(
      "Page.addScriptToEvaluateOnNewDocument",
      {
        source: `localStorage.clear();
          localStorage.setItem("fenrir-board-lang", "en");
          localStorage.setItem("fenrir-board-theme", "light");
          window.EventSource = class extends EventTarget {
            constructor() { super(); window.board = this; }
            close() {}
          };`,
      },
    );
    this.#script = identifier;
    // A new file each time: the same address with another hash would not load again.
    const file = join(this.directory, `board-${++this.#files}.html`);
    await writeFile(file, renderBoardPage(snapshot ? { snapshot } : {}));
    await this.send("Page.navigate", { url: pathToFileURL(file).href + hash });
    await this.until(
      snapshot
        ? `document.querySelector(".kanban, .canvas")`
        : `window.board && document.querySelector(".waiting")`,
    );
    // Until then a mouse move would meet a page that has not been painted.
    await this.run(
      "new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))",
    );
  }
  /** Opens a page of a running board, with its real connection for updates. */
  async visit(url: string): Promise<void> {
    if (this.#script)
      await this.send("Page.removeScriptToEvaluateOnNewDocument", {
        identifier: this.#script,
      });
    this.#script = undefined;
    await this.send("Page.navigate", { url });
  }
  async push(overview: BoardOverview): Promise<void> {
    await this.run(
      `window.board.dispatchEvent(new MessageEvent("overview", { data: ${JSON.stringify(JSON.stringify(overview))} }))`,
    );
    await this.until(`document.querySelector(".kanban")`);
  }
  all<T>(selector: string, expression: string): Promise<T[]> {
    return this.run(
      `[...document.querySelectorAll(${JSON.stringify(selector)})].map((e) => ${expression})`,
    );
  }
  texts(selector: string): Promise<string[]> {
    return this.all(selector, "e.textContent");
  }
  async rect(selector: string): Promise<Rect> {
    const [rect] = await this.all<Rect>(
      selector,
      "e.getBoundingClientRect().toJSON()",
    );
    if (!rect) throw new Error(`Not on the page: ${selector}`);
    return rect;
  }
  async #mouse(type: string, x: number, y: number): Promise<void> {
    await this.send("Input.dispatchMouseEvent", {
      type,
      x,
      y,
      button: type === "mouseMoved" ? "none" : "left",
      clickCount: type === "mouseMoved" ? 0 : 1,
    });
  }
  /** Moves the mouse to the middle of the element, or to a point `down` from its top. */
  async hover(selector: string, down?: number): Promise<[number, number]> {
    const { left, top, right, bottom } = await this.rect(selector);
    const at: [number, number] = [
      (left + right) / 2,
      down === undefined ? (top + bottom) / 2 : top + down,
    ];
    await this.#mouse("mouseMoved", ...at);
    return at;
  }
  async click(selector: string, down?: number): Promise<void> {
    const at = await this.hover(selector, down);
    await this.#mouse("mousePressed", ...at);
    await this.#mouse("mouseReleased", ...at);
  }
  async key(key: "Tab" | "Enter" | "Escape"): Promise<void> {
    const code = { Tab: 9, Enter: 13, Escape: 27 }[key];
    const event = {
      key,
      code: key,
      windowsVirtualKeyCode: code,
      ...(key === "Enter" ? { text: "\r" } : {}),
    };
    await this.send("Input.dispatchKeyEvent", { type: "keyDown", ...event });
    await this.send("Input.dispatchKeyEvent", { type: "keyUp", ...event });
  }
  /** How many pixels of this part of the page an element draws, whatever is behind it. */
  async pixelsOf(selector: string, clip: Rect): Promise<number> {
    const picture = async () => {
      const { data } = await this.send<{ data: string }>(
        "Page.captureScreenshot",
        {
          format: "png",
          clip: {
            x: clip.left,
            y: clip.top,
            width: clip.right - clip.left,
            height: clip.bottom - clip.top,
            scale: 1,
          },
        },
      );
      return `data:image/png;base64,${data}`;
    };
    const drawn = await picture();
    await this.run(
      `document.querySelector(${JSON.stringify(selector)}).style.visibility = "hidden"`,
    );
    const hidden = await picture();
    return this.run(`(async () => {
      const pixels = async (src) => {
        const image = new Image();
        image.src = src;
        await image.decode();
        const canvas = document.createElement("canvas");
        canvas.width = image.width;
        canvas.height = image.height;
        const context = canvas.getContext("2d");
        context.drawImage(image, 0, 0);
        return context.getImageData(0, 0, image.width, image.height).data;
      };
      const [a, b] = [await pixels("${drawn}"), await pixels("${hidden}")];
      let count = 0;
      for (let i = 0; i < a.length; i += 4)
        if (Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]) > 60)
          count++;
      return count;
    })()`);
  }
}

const at = "2026-01-01T00:00:00Z";
const counts = (total: number, done: number): TaskCounts => ({
  total,
  done,
  open: total - done,
  waiting_user: 0,
  running: total - done,
  checking: 0,
  rework: 0,
  failed: 0,
  ready: 0,
  planned: 0,
  dropped: 0,
});
const lane = (patch: Partial<RunLaneSummary> = {}): RunLaneSummary => ({
  role: "worker",
  kind: "codex",
  model: "example-model",
  effort: "high",
  model_source: "config",
  status: "running",
  started_at: at,
  ...patch,
});
const sub = (
  number: number,
  title: string,
  status: SubTicketSummary["status"],
  after: number[] = [],
): SubTicketSummary => ({
  id: `t${number}`,
  number,
  url: `https://github.com/example/garden/issues/${number}`,
  title: `Garden part ${number - 10}: ${title}`,
  status,
  after: after.map((n) => `t${n}`),
  lane:
    status === "running"
      ? lane()
      : status === "done"
        ? lane({ status: "succeeded" })
        : null,
});
const four = (
  first: SubTicketSummary["status"],
  second: SubTicketSummary["status"],
): SubTicketSummary[] => [
  sub(11, "beds and paths", first),
  sub(12, "water for every bed", second, [11]),
  sub(13, "a fence around the beds", "planned", [12]),
  sub(14, "tools and a shed", "running", [11]),
];
const run = (patch: Partial<RunSummary> = {}): RunSummary => ({
  id: "issue-10-garden",
  level: "full",
  status: "active",
  phase: "build",
  counts: counts(4, 1),
  active_agents: 1,
  lanes: 1,
  waiting: [],
  host: {
    state: "waiting",
    note: null,
    turns: 3,
    model: null,
    effort: null,
    context_used: null,
    usage: { cost: { amount: 2.4, currency: "USD" } },
  },
  requirement_title: null,
  updated_at: at,
  warnings: [],
  usage: null,
  title: "Plan the garden",
  issues: [10],
  branches: [],
  started_at: at,
  latest_lane: lane(),
  sub_tickets: [],
  ...patch,
});
const spec = (): SpecSummary => ({
  number: 10,
  title: "Plan the garden",
  url: "https://github.com/example/garden/issues/10",
  state: "open",
  status: "idle",
  labels: [],
  progress: { done: 1, total: 4 },
  counts: counts(4, 1),
  waiting: [],
  updated_at: at,
  closed_at: null,
  prs: [],
});
const card = (
  subs: SubTicketSummary[],
  patch: Partial<TrackingCard> = {},
): TrackingCard => ({
  key: "run:issue-10-garden",
  column: "build",
  title: "Plan the garden",
  waiting: false,
  waiting_items: [],
  labels: [],
  issues: [{ number: 10, title: "Plan the garden", url: null, state: "open" }],
  run: run({ sub_tickets: subs }),
  spec: spec(),
  sub_tickets: subs,
  updated_at: at,
  ...patch,
});
const board = (...cards: TrackingCard[]): BoardOverview => {
  const columns: Record<TrackingColumn, TrackingCard[]> = {
    todo: [],
    plan: [],
    build: [],
    review: [],
    ship: [],
    done: [],
  };
  for (const item of cards) columns[item.column].push(item);
  return {
    generated_at: at,
    project: "garden",
    current_run: null,
    runs: cards.flatMap((item) => item.run ?? []),
    specs: cards.flatMap((item) => item.spec ?? []),
    loose: [],
    tracker: {
      state: "ok",
      repo: "example/garden",
      synced_at: at,
      error: null,
    },
    tracking: {
      counts: { todo: 0, in_progress: cards.length, waiting: 0, done: 0 },
      columns,
    },
    roles_config: {
      status: "missing",
      path: null,
      legacy: false,
      revision: null,
      roles: [],
      host: null,
      settings: null,
      error: null,
    },
  };
};
const task = (
  id: string,
  status: BoardTask["status"],
  after: string[],
  order: number,
): BoardTask => ({
  id,
  title: `Task ${id}`,
  owner: "worker",
  after,
  status,
  note: null,
  refs: [],
  attempts: [],
  lanes: [],
  current_lane: null,
  last_activity_at: at,
  updated_at: at,
  verdict: null,
  verdict_at: null,
  sent_back_by: null,
  created_at: at,
  order,
});
const detail = (tasks: BoardTask[]): RunDetail => ({
  summary: run(),
  phases: [],
  tasks,
  lanes: [],
  files: [],
  decisions: [],
  event_count: tasks.length,
  as_of: null,
  reworks: [],
  flow_steps: [],
  talk: [],
});
const agentLane = (agent: string, usage: AgentLane["usage"]): AgentLane => ({
  key: `${agent}#1`,
  agent,
  attempt: 1,
  role: "worker",
  kind: "codex",
  home: null,
  new_session: null,
  branch: null,
  task: null,
  resumed: false,
  status: "succeeded",
  session_id: null,
  exit_code: 0,
  recovered: false,
  dispatched_at: at,
  started_at: at,
  ended_at: at,
  activities: [],
  activity_total: 0,
  from_run_json: false,
  model: null,
  effort: null,
  model_source: null,
  usage,
});
const ticketDetail = (tasks: BoardTask[]): SpecDetail => ({
  ...detail(tasks),
  spec: spec(),
  lanes_by: "role",
  lane_labels: { worker: "worker" },
});
/** The home page with these cards; the run and the spec have the cards' sub-tickets as tasks. */
const snapshot = (...cards: TrackingCard[]): BoardSnapshot => ({
  overview: board(...cards),
  runs: {
    "issue-10-garden": detail(
      cards[0]?.sub_tickets.map((item, i) =>
        task(item.id, item.status, item.after, i),
      ) ?? [],
    ),
  },
  specs: {
    10: ticketDetail([task("#11", "ready", [], 0)]),
  },
});

const browser = findBrowser();
it.runIf(process.env.CI)("has a browser to render the page with in CI", () => {
  expect(browser).toBeDefined();
});
describe.skipIf(!browser)("board page in a browser", () => {
  let tab: Tab;
  beforeAll(async () => {
    tab = await Tab.start(browser ?? "");
  });
  afterAll(() => tab?.stop());
  const hash = () => tab.run<string>("location.hash");

  it("reloads a page left open when another board process answers", async () => {
    const template = await createRepoTemplate({ files: {} });
    const root = await template.copy("fenrir-board-reload");
    const serve = (port: number) =>
      startBoardServer({ root, port, tracker: null, listModels: null });
    const id = `document.querySelector('meta[name="fenrir-board"]')?.content`;
    let server = await serve(0);
    try {
      await tab.visit(`${server.url}#run=garden`);
      await tab.until(`${id} && document.querySelector(".pulse:not(.off)")`);
      const first = await tab.run<string>(id);
      await server.close();
      server = await serve(server.port);
      await vi.waitFor(
        // A question asked during the reload ends with an error; ask again.
        async () =>
          expect(
            await tab.run<boolean>(
              `Boolean(${id} && ${id} !== "${first}" && document.querySelector(".pulse:not(.off)"))`,
            ),
          ).toBe(true),
        { timeout: within(0.5), interval: within(0.002) },
      );
      expect(await hash()).toBe("#run=garden");
    } finally {
      await tab.send("Page.navigate", { url: "about:blank" });
      await server.close();
      await rm(root, { recursive: true, force: true, maxRetries: 20 });
      await template.dispose();
    }
  });

  it("reads and changes the configuration from the home page and a run page", async () => {
    const template = await createRepoTemplate({ files: {} });
    const root = await template.copy("fenrir-board-settings");
    const file = join(root, ".fenrir/config.yaml");
    await mkdir(join(root, ".fenrir/runs/garden"), { recursive: true });
    await writeFile(
      join(root, ".fenrir/runs/garden/events.jsonl"),
      formatEvent("garden", {
        source: "host",
        type: "phase.marked",
        phase: "build",
      }),
    );
    await writeFile(
      file,
      `roles:
  worker:
    kind: codex
    packet: worker
    launch_args: [--sandbox, workspace-write]
plan_partner: worker
review: { role: worker, max_cycles: 1 }
host:
  kind: claude
  launch_args: [--allowedTools, "Read,Bash(git:*),${"Bash(example:*),".repeat(6)}Edit"]
`,
    );
    const server = await startBoardServer({
      root,
      port: 0,
      tracker: null,
      listModels: null,
    });
    const saved = async (text: string) =>
      vi.waitFor(
        async () => expect(await readFile(file, "utf8")).toContain(text),
        {
          timeout: within(0.3),
          interval: within(0.002),
        },
      );
    const settings = `document.querySelector(".top .tools [aria-haspopup=dialog]")`;
    try {
      for (const page of ["", "#run=garden"]) {
        await tab.visit("about:blank");
        await tab.visit(`${server.url}${page}`);
        await tab.until(settings);
        await tab.run(`${settings}.click()`);
        // Models first: changing a model takes no more clicks than before.
        await tab.until(`document.querySelector(".rm-pick")`);
        await tab.run(`document.getElementById("st-tab-config").click()`);
        await tab.until(`document.querySelector(".st-fold")`);
        const text = await tab.run<string>(
          `document.querySelector(".rm-sheet").textContent`,
        );
        expect(text).toContain("--sandbox");
        expect(text).toContain("Bash(git:*),");
      }
      expect(
        await tab.run<number>(
          `(() => { const s = document.querySelector(".rm-sheet"); return s.scrollWidth - s.clientWidth; })()`,
        ),
      ).toBe(0);
      await tab.run(
        `document.querySelector('[aria-labelledby="st-host"] .rm-seg button:nth-child(3)').click()`,
      );
      await saved("max_open: 3");
      const field = `document.querySelector('[aria-labelledby="st-host"] .st-num')`;
      const type = (value: string) =>
        tab.run(
          `(() => { const f = ${field}; f.focus(); f.value = "${value}"; f.dispatchEvent(new Event("input", { bubbles: true })); })()`,
        );
      await type("900");
      await tab.key("Enter");
      await tab.until(`${field}.getAttribute("aria-invalid") === "true"`);
      // The first Esc takes the text back, the panel stays open.
      await tab.key("Escape");
      await tab.until(`${field}?.value === "30"`);
      await type("45");
      await tab.key("Enter");
      await saved("max_turns: 45");
      await tab.key("Escape");
      await tab.until(`!document.querySelector(".rm-sheet")`);
    } finally {
      await tab.visit("about:blank");
      await server.close();
      await rm(root, { recursive: true, force: true, maxRetries: 20 });
      await template.dispose();
    }
  });

  it("shows the sub-tickets as a strip and a list", async () => {
    await tab.open(snapshot(card(four("failed", "planned"))));
    expect(await tab.texts(".kcell")).toEqual(["11", "12", "13", "14"]);
    expect(await tab.all(".kcell", "e.className")).toEqual([
      "kcell c-failed",
      "kcell c-planned blocked",
      "kcell c-planned",
      "kcell c-running",
    ]);
    expect(await tab.texts(".kline .t")).toEqual([
      "beds and paths",
      "water for every bed",
      "a fence around the beds",
      "tools and a shed",
    ]);
    expect(await tab.texts(".kline .kdep")).toEqual(["←11", "←12"]);
    expect(await tab.texts(".kline .kw")).toEqual([
      "worker · codex · example-model",
    ]);
    const names = [
      "#11 Garden part 1: beds and paths, Failed",
      "#12 Garden part 2: water for every bed, Planned · waits for #11 (failed)",
      "#13 Garden part 3: a fence around the beds, Planned · waits for #12",
      "#14 Garden part 4: tools and a shed, Running · worker · codex · example-model · high",
    ];
    for (const selector of [".kcell", ".kline"])
      expect(await tab.all(selector, "e.ariaLabel")).toEqual(names);
    expect(await tab.texts(".kmeter, .ksub, .kagent")).toEqual([]);
  });

  it("shows only the strip once all are done, and other cards as before", async () => {
    const done = four("done", "done").map(
      (item): SubTicketSummary => ({ ...item, status: "done" }),
    );
    await tab.open(snapshot(card(done)));
    expect(await tab.texts(".kcell")).toHaveLength(4);
    expect(await tab.texts(".klines")).toEqual([]);
    await tab.open(snapshot(card([])));
    expect(await tab.texts(".ksubs")).toEqual([]);
    expect(await tab.texts(".ksub, .kagent")).toHaveLength(2);
    // A run counts its tasks in text only; tasks are added while it runs.
    expect(await tab.texts(".kmeter")).toEqual([]);
    expect(await tab.texts(".krun")).toEqual([
      "issue-10-gardenBuild · 1/4Full process",
    ]);
    // The usual level has no mark.
    await tab.open(snapshot(card([], { run: run({ level: "lite" }) })));
    expect(await tab.texts(".krun")).toEqual(["issue-10-gardenBuild · 1/4"]);
  });

  it("keeps the line of an agent that works on none of the sub-tickets", async () => {
    const subs = four("done", "done").slice(0, 2);
    const reviewer = lane({ role: "reviewer" });
    await tab.open(
      snapshot(
        card(subs, { run: run({ sub_tickets: subs, latest_lane: reviewer }) }),
      ),
    );
    expect(await tab.texts(".kagent .who")).toEqual(["reviewer"]);
  });

  it("opens the sub-ticket from a cell or a row, and the run from the rest", async () => {
    const page = snapshot(card(four("done", "running")));
    await tab.open(page);
    await tab.click(".kcell:nth-child(2)");
    expect(await hash()).toBe("#run=issue-10-garden&task=t12");
    await tab.until(`document.querySelector(".node.sel")`);
    expect(await tab.texts(".node.sel .title")).toEqual(["Task t12"]);

    await tab.open(page);
    await tab.click(".kline:nth-child(3)");
    expect(await hash()).toBe("#run=issue-10-garden&task=t13");

    await tab.open(page);
    await tab.run(`document.querySelector(".kcell:nth-child(4)").focus()`);
    await tab.key("Enter");
    expect(await hash()).toBe("#run=issue-10-garden&task=t14");

    await tab.open(page);
    await tab.click(".ktitle");
    expect(await hash()).toBe("#run=issue-10-garden");
  });

  it("opens the ticket in the spec when there is no run", async () => {
    const subs = [{ ...sub(11, "beds and paths", "ready"), id: "#11" }];
    await tab.open(
      snapshot(card(subs, { key: "spec:10", column: "todo", run: null })),
    );
    await tab.click(".kcell");
    expect(await hash()).toBe("#spec=10&task=%2311");
    await tab.until(`document.querySelector(".side-head .x")`);
    expect(await tab.texts(".side-head h2")).toEqual(["Task #11"]);
  });

  it("folds the done ones of many, and keeps them open over live updates", async () => {
    const subs = Array.from({ length: 9 }, (_, i) =>
      sub(11 + i, `bed ${i + 1}`, i < 5 ? "done" : i < 7 ? "running" : "ready"),
    );
    const fold = () =>
      tab.all<string>(".fold", "e.ariaExpanded + ' ' + e.ariaLabel");
    await tab.open(null);
    await tab.push(board(card(subs)));
    expect(await tab.texts(".kcell")).toEqual(["5", "16", "17", "18", "19"]);
    expect(await tab.texts(".kline b")).toEqual(["16", "17"]);
    expect(await fold()).toEqual(["false 5 done, show all 9"]);
    await tab.click(".fold");
    expect(await fold()).toEqual(["true 5 done, collapse"]);
    expect(await tab.texts(".kcell")).toHaveLength(10);
    expect(await tab.texts(".kline")).toHaveLength(9);
    // The card moves to another column, so it is built anew.
    await tab.push(board(card(subs, { column: "review", title: "Moved" })));
    expect(await tab.texts(".k-review .ktitle")).toEqual(["Moved"]);
    expect(await tab.texts(".kline")).toHaveLength(9);
    await tab.run(`document.querySelector(".fold").focus()`);
    await tab.key("Enter");
    expect(await tab.texts(".kline")).toHaveLength(2);
    expect(await hash()).toBe("");
  });

  it("explains a cell in a tooltip outside the card", async () => {
    await tab.open(snapshot(card(four("done", "running"))));
    await tab.hover(".kcell:nth-child(3)");
    expect(await tab.texts(".ktip")).toEqual([
      "#13 Garden part 3: a fence around the bedsPlanned · waits for #12",
    ]);
    expect(await tab.texts(".kcard .ktip")).toEqual([]);
    expect(await tab.texts(".kcell.dep")).toEqual(["12"]);
    expect(await tab.texts(".kline.peer b")).toEqual(["13"]);
    expect((await tab.rect(".ktip")).top).toBeGreaterThanOrEqual(
      (await tab.rect(".ksubs")).bottom,
    );
    await tab.key("Escape");
    expect(await tab.texts(".ktip, .dep, .peer")).toEqual([]);

    // Keyboard focus shows it as well, and moving on takes it to the next one.
    await tab.run(`document.querySelector(".kcard").focus()`);
    await tab.key("Tab");
    expect((await tab.texts(".ktip"))[0]).toContain("#11 ");
    await tab.key("Tab");
    expect((await tab.texts(".ktip"))[0]).toContain("#12 ");

    // No room below the sub-tickets.
    const { bottom } = await tab.rect(".ksubs");
    await tab.open(snapshot(card(four("done", "running"))), {
      width: 1200,
      height: Math.round(bottom) + 20,
    });
    await tab.hover(".kcell:nth-child(1)");
    const tip = await tab.rect(".ktip");
    expect(tip.bottom).toBeLessThanOrEqual((await tab.rect(".ksubs")).top);
    expect(tip.top).toBeGreaterThanOrEqual(0);
  });

  it("shows an issue's labels in one line, in GitHub's colors", async () => {
    const labels = [
      { name: "bug", color: "d73a4a" },
      { name: "area: north wall", color: "000000" },
      { name: "good first issue", color: "ffffff" },
      { name: "no color", color: null },
    ];
    const todo = (key: string, list: typeof labels) =>
      card([], {
        key,
        column: "todo",
        run: null,
        spec: null,
        labels: list,
      });
    const long = [{ name: "a very long name ".repeat(9), color: "0e8a16" }];
    await tab.open(
      snapshot(
        todo("issue:1", labels),
        todo("issue:2", long),
        todo("issue:3", []),
      ),
      { width: 1200 },
    );
    const rows = await tab.all<{
      shown: string[];
      more: string | null;
      name: string | null;
      inside: boolean;
      height: number;
    }>(
      ".klabels",
      `(() => {
          const shown = [...e.querySelectorAll(".klabel:not(.over)")];
          const right = e.closest(".kcard").getBoundingClientRect().right;
          return {
            shown: shown.map((label) => label.textContent),
            more: e.querySelector(".kmorelabels")?.textContent ?? null,
            name: e.getAttribute("aria-label"),
            inside: [...e.children].every((child) =>
              child.classList.contains("over") ||
              child.getBoundingClientRect().right <= right),
            height: e.getBoundingClientRect().height,
          };
        })()`,
    );
    expect(rows).toHaveLength(2);
    const [first, second] = rows;
    expect(first?.shown[0]).toBe("bug");
    expect(first?.more).toBe(`+${4 - (first?.shown.length ?? 0)}`);
    expect(first?.name).toBe(
      "Labels: bug, area: north wall, good first issue, no color",
    );
    expect(second?.shown).toHaveLength(1);
    expect(second?.more).toBeNull();
    expect(rows.every((row) => row.inside && row.height < 24)).toBe(true);
  });

  it("keeps the text on colored tags readable in both themes", async () => {
    const names = ["ffffff", "000000", "fbca04", "0075ca", "d73a4a"];
    for (const theme of ["light", "dark"]) {
      const page = snapshot(
        card(four("failed", "planned")),
        ...names.map((color) =>
          card([], {
            key: color,
            column: "todo",
            run: null,
            spec: null,
            labels: [{ name: "label", color }],
          }),
        ),
      );
      const shown = page.runs["issue-10-garden"];
      if (shown) shown.phases = [{ phase: "build", at, note: null }];
      for (const [hash, least] of [
        ["", 20],
        ["#run=issue-10-garden", 5],
      ] as const) {
        await tab.open(page, { hash });
        await tab.run(
          `document.documentElement.setAttribute("data-theme", "${theme}")`,
        );
        const { count, low } = await tab.run<{
          count: number;
          low: string[];
        }>(`(async () => {
          await new Promise((done) => setTimeout(done, 400));
          const context = document.createElement("canvas")
            .getContext("2d", { willReadFrequently: true });
          const pixel = (color) => {
            context.clearRect(0, 0, 1, 1);
            context.fillStyle = color;
            context.fillRect(0, 0, 1, 1);
            return [...context.getImageData(0, 0, 1, 1).data];
          };
          const light = (color) => {
            const [r, g, b] = pixel(color).map((value) => {
              const x = value / 255;
              return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
            });
            return 0.2126 * r + 0.7152 * g + 0.0722 * b;
          };
          const ground = (e) => {
            for (let at = e; at; at = at.parentElement) {
              const color = getComputedStyle(at).backgroundColor;
              if (pixel(color)[3] === 255) return color;
            }
            return "white";
          };
          const tags = [...document.querySelectorAll(
            ".kstat, .khead .kn, .knum, .klabel, .kphase, .who, .money, .hero, .ph, .level, [class*=h-]")];
          return { count: tags.length, low: tags.flatMap((e) => {
            const a = light(getComputedStyle(e).color), b = light(ground(e)),
              ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
            return ratio < 4.5
              ? [e.className + " " + e.textContent + " " + ratio.toFixed(2)]
              : [];
          }) };
        })()`);
        expect(count).toBeGreaterThanOrEqual(least);
        expect(low, `${theme} ${hash}`).toEqual([]);
      }
    }
  });

  it("fits a narrow column, with the cost at the end of the host's line", async () => {
    const subs = four("failed", "planned").map((item) => ({
      ...item,
      number: 1000 + (item.number ?? 0),
      title: `${item.title} and every other thing that a garden of this size needs`,
    }));
    await tab.open(snapshot(card(subs)), { width: 1200 });
    expect(
      await tab.all(
        ".kcard, .ksubs, .kcells, .kcell, .kline, .khost, .krun",
        "[e.className, e.scrollWidth - e.clientWidth]",
      ),
    ).toSatisfy((all: [string, number][]) =>
      all.every(([, over]) => over <= 0),
    );
    expect(await tab.texts(".khost")).toEqual([
      "Fenrir waitingEst. cost $2.40",
    ]);
    const line = await tab.rect(".khost"),
      cost = await tab.rect(".kcost");
    expect(Math.abs(line.right - cost.right)).toBeLessThan(1);
    expect(cost.bottom - cost.top).toBeLessThanOrEqual(line.bottom - line.top);
    const quiet = run();
    await tab.open(
      snapshot(
        card([], {
          run: { ...quiet, host: quiet.host && { ...quiet.host, usage: null } },
        }),
      ),
    );
    expect(await tab.texts(".khost")).toEqual(["Fenrir waiting"]);
  });

  it.each([
    ["run", "#run=issue-10-garden"],
    ["spec", "#spec=10"],
  ])("draws the line between two neighbors in a %s", async (_, address) => {
    const tasks = [task("a", "done", [], 0), task("b", "running", ["a"], 1)];
    await tab.open(
      {
        overview: board(card([])),
        runs: { "issue-10-garden": detail(tasks) },
        specs: { 10: ticketDetail(tasks) },
      },
      { hash: address },
    );
    const { left, top, right, bottom } = await tab.rect(".edge");
    expect(bottom - top, "a level line").toBe(0);
    // The middle, away from the two tasks and the arrow.
    const quarter = (right - left) / 4;
    const middle = {
      left: Math.round(left + quarter),
      right: Math.round(right - quarter),
      top: Math.round(top) - 6,
      bottom: Math.round(top) + 6,
    };
    // Dashed, so the line covers about half of its length.
    expect(await tab.pixelsOf(".edge", middle)).toBeGreaterThan(
      (middle.right - middle.left) / 2,
    );
  });

  /** The run page of a card whose agents used this, one lane each. */
  const runPage = (
    patch: Partial<RunSummary>,
    lanes: AgentLane["usage"][] = [],
    issues = [10],
  ): BoardSnapshot => {
    const summary = run(patch),
      page = snapshot(
        card([], {
          run: summary,
          issues: issues.map((number) => ({
            number,
            title: null,
            url: null,
            state: null,
          })),
        }),
      ),
      shown = page.runs[summary.id];
    if (!shown) throw new Error("The run is not in the snapshot.");
    page.runs[summary.id] = {
      ...shown,
      summary,
      tasks: [task("build", "running", [], 0)],
      lanes: lanes.map((usage, i) => agentLane(`worker-${i}`, usage)),
    };
    return page;
  };
  const runHash = "#run=issue-10-garden";
  const usd = (amount: number) => ({
    input_tokens: 600_000,
    output_tokens: 15_500,
    cost: { amount, currency: "USD" },
  });

  it("heads a run with its issue, the way back and what the whole run used", async () => {
    const page = runPage({ usage: usd(3.4) }, [usd(1)]);
    await tab.open(page, { hash: runHash });
    expect(
      await tab.all(".hero a", "[e.textContent, e.getAttribute('href')]"),
    ).toEqual([["#10", "https://github.com/example/garden/issues/10"]]);
    expect(await tab.texts(".top h1 .rt-issue")).toEqual(["Plan the garden"]);
    expect(await tab.texts(".run-facts > span")).toEqual([
      "Fenrir waiting",
      "Tokens in 600k",
      "out 16k",
      "Cost $3.40",
    ]);
    // The number and the title are not repeated in the top bar.
    expect((await tab.texts(".gbar")).join()).not.toMatch(/#10|Plan the/);
    expect(await tab.texts(".top .kmeter")).toEqual([]);
  });
  it("marks a cost that leaves agents out, and shows none without a report", async () => {
    const tokensOnly = { input_tokens: 5, output_tokens: 5 };
    await tab.open(runPage({ usage: usd(2.4) }, [tokensOnly]), {
      hash: runHash,
    });
    expect((await tab.texts(".run-facts > span")).at(-1)).toBe("Cost $2.40+");
    await tab.open(runPage({ usage: tokensOnly, host: null }, [tokensOnly]), {
      hash: runHash,
    });
    expect(await tab.texts(".run-facts > span")).toEqual([
      "Tokens in 5",
      "out 5",
    ]);
  });
  it.each([runHash, "#spec=10"])(
    "leads back from %s with the logo, the link and the keyboard",
    async (from) => {
      const page = runPage({});
      for (const link of [".ghome", ".back"]) {
        await tab.open(page, { hash: from });
        await tab.click(link);
        await tab.until(`document.querySelector(".kanban")`);
        await tab.open(page, { hash: from });
        await tab.run(`document.querySelector("${link}").focus()`);
        await tab.key("Enter");
        await tab.until(`document.querySelector(".kanban")`);
      }
    },
  );
  it("keeps the run header inside a narrow window", async () => {
    const title = "A long title about beds, paths and water ".repeat(8);
    for (const issues of [[10], [], [101, 102, 103, 1004]]) {
      const page = runPage({ title, usage: usd(3.4) }, [], issues);
      for (const cards of Object.values(page.overview.tracking.columns))
        for (const item of cards) item.title = title;
      for (const width of [1100, 420]) {
        await tab.open(page, { hash: runHash, width });
        const edge = await tab.run<number>(
          "document.documentElement.clientWidth",
        );
        for (const part of [".hero > *", ".run-facts > *", ".rt-issue"])
          for (const right of await tab.all<number>(
            part,
            "e.getBoundingClientRect().right",
          ))
            expect(right, `${part} at ${width}`).toBeLessThanOrEqual(edge);
        const tools = await tab.rect(".top .tools");
        const facts = await tab.rect(".run-facts");
        expect(facts.top).toBeGreaterThan(tools.bottom);
      }
    }
  });
  it("has a plain, neutral background in both themes", async () => {
    await tab.open(runPage({}), { hash: runHash });
    const background = () =>
      tab.all(
        "body",
        "[getComputedStyle(e).backgroundColor, getComputedStyle(e).backgroundImage]",
      );
    expect(await background()).toEqual([["rgb(250, 250, 250)", "none"]]);
    await tab.run(`document.documentElement.dataset.theme = "dark"`);
    expect(await background()).toEqual([["rgb(22, 22, 23)", "none"]]);
  });
});
