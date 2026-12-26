import { expect, it } from "vitest";
import { saveConfig } from "../board-ui/lib/role-models.js";
import { argLines, parseSetting } from "../board-ui/lib/settings.js";
import { BOARD_STRINGS } from "../src/board/strings.js";
import { SETTING_KEYS, SETTING_RANGES } from "../src/config/settings.js";

it("accepts whole numbers inside the range only", () => {
  expect(parseSetting("host.max_turns", " 45 ")).toBe(45);
  expect(parseSetting("host.max_turns", "500")).toBe(500);
  for (const raw of ["", " ", "0", "501", "1.5", "-3", "1e2", "0x10", "ten"])
    expect(parseSetting("host.max_turns", raw), raw).toBeNull();
});

it("puts values under their options and breaks a long list at its own commas", () => {
  const list = `Read,Edit(/docs/**),Bash(example a,b:*),${"Bash(x:*),".repeat(4)}Write`;
  expect(argLines(["--allowedTools", list]).map((line) => line.text)).toEqual([
    "--allowedTools",
    "Read,",
    "Edit(/docs/**),",
    "Bash(example a,b:*),",
    ...Array(4).fill("Bash(x:*),"),
    "Write",
  ]);
  const override = `provider={name="example",${"a".repeat(60)}="b"}`;
  expect(argLines(["-c", override, "Read,Edit"])).toEqual([
    { text: "-c", nested: false },
    { text: override, nested: true },
    { text: "Read,Edit", nested: true },
  ]);
});

it("saves a setting through its own route", async () => {
  let sent: [string, unknown] | undefined;
  const send = (async (url: string, init: RequestInit) => {
    sent = [url, JSON.parse(String(init.body))];
    return new Response("{}", { status: 500 });
  }) as typeof fetch;
  await saveConfig("settings", { "host.max_open": 3 }, "rev", "token", send);
  expect(sent).toEqual([
    "/api/config/settings",
    { "host.max_open": 3, revision: "rev" },
  ]);
});

it("names every setting and when it applies, in both languages", () => {
  for (const strings of Object.values(BOARD_STRINGS))
    for (const key of SETTING_KEYS) {
      expect(strings).toHaveProperty([`settings.${key}`]);
      expect(strings).toHaveProperty([`settings.when.${key}`]);
    }
  expect(SETTING_KEYS).toHaveLength(Object.keys(SETTING_RANGES).length + 1);
});
