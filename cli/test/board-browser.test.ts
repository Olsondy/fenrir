import { ChildProcess, spawn } from "node:child_process";
import { afterEach, describe, expect, it, vi } from "vitest";
import { openBrowser } from "../src/board/auto.js";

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
