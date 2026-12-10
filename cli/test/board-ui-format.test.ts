import { describe, expect, it } from "vitest";
import {
  dur,
  githubUrl,
  money,
  tidy,
  tidyPaths,
  tokens,
} from "../board-ui/lib/format.js";

describe("board formatting", () => {
  it("formats durations, usage, paths and links", () => {
    expect(dur(65000)).toBe("1m 05s");
    expect(dur(-1)).toBe("–");
    expect(tokens(1800000)).toBe("1.8M");
    expect(tokens(238000)).toBe("238k");
    expect(tokens(950)).toBe("950");
    expect(money({ amount: 0.25, currency: "USD" })).toBe("$0.25");
    expect(money({ amount: 0.25, currency: "EUR" })).toBe("0.25 EUR");
    expect(tidy("D:\\a\\b\\c\\d.ts")).toBe("…/c\\d.ts");
    expect(tidy("/a/b/c/d.ts")).toBe("…/c/d.ts");
    expect(githubUrl("https://github.com/a/b")).toBe("https://github.com/a/b");
    expect(githubUrl("https://example.com")).toBeNull();
  });
  it("shortens paths within commands while preserving other text", () => {
    expect(
      tidyPaths("copy C:\\one\\two\\three\\file.ts /one/two/three/file.ts"),
    ).toBe("copy …/three\\file.ts …/three/file.ts");
    expect(tidyPaths("open \\one\\two\\three\\file.ts and /one/two")).toBe(
      "open …/three\\file.ts and /one/two",
    );
  });
  it("keeps URLs whole and shortens forward-slash drive and dotted paths", () => {
    expect(tidyPaths("open https://github.com/acme/repo/pull/42 now")).toBe(
      "open https://github.com/acme/repo/pull/42 now",
    );
    for (const url of [
      "https://github.com/my-org/my-repo/pull/42",
      "https://github.com/acme/fenrir/blob/feat/board-run-page/cli/views/RunView.tsx",
      // Every case carries a path long enough that tidy() would shorten it.
      "https://example.com/a~b/c?d=e/f/g/h#i/j/k/l",
      "https://example.com/view?path=src/a/b/c.ts",
      "https://example.com/login?next=/one/two/three",
      "http://127.0.0.1:4317/api/runs/demo/file?path=.fenrir/runs/demo/receipts/1.md",
      "https://example.com/wiki/Foo_(a/b/c/d)",
      "https://example.com/a;b/c/d/e,f/g/h/i",
      "file:///D:/one/two/three/file.ts",
    ]) {
      expect(tidyPaths(`open ${url} now`)).toBe(`open ${url} now`);
    }
    expect(tidyPaths('--out="D:\\one\\two\\three\\x.md"')).toBe(
      '--out="…/three\\x.md"',
    );
    expect(tidyPaths("edit C:/one/two/three/file.ts")).toBe(
      "edit …/three/file.ts",
    );
    expect(tidyPaths("read .fenrir/runs/demo/plan.md")).toBe(
      "read …/demo/plan.md",
    );
  });
});
