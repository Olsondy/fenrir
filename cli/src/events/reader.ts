import { open } from "node:fs/promises";
import { retryTransient } from "../run/store.js";
import { eventSchema, type RunEvent } from "./schema.js";

/** Reads only appended bytes. Without callbacks it retains just the latest time and a torn line. */
export class EventReader {
  private offset = 0;
  private pending: Buffer = Buffer.alloc(0);
  malformed = 0;
  latestAt: number | null = null;

  constructor(
    private readonly file: string,
    private readonly onEvent?: (event: RunEvent) => void,
    private readonly onReset?: () => void,
  ) {}

  async poll(): Promise<void> {
    let appended: { reset: boolean; bytes: Buffer; offset: number };
    try {
      appended = await retryTransient(async () => {
        const handle = await open(this.file, "r");
        try {
          const { size } = await handle.stat();
          const reset = size < this.offset;
          const start = reset ? 0 : this.offset;
          const bytes = Buffer.alloc(size - start);
          let length = 0;
          while (length < bytes.length) {
            const read = await handle.read(
              bytes,
              length,
              bytes.length - length,
              start + length,
            );
            if (read.bytesRead === 0) break;
            length += read.bytesRead;
          }
          return {
            reset,
            bytes: bytes.subarray(0, length),
            offset: start + length,
          };
        } finally {
          await handle.close();
        }
      });
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "ENOENT" && code !== "ENOTDIR") throw error;
      appended = { reset: true, bytes: Buffer.alloc(0), offset: 0 };
    }
    if (appended.reset) {
      this.pending = Buffer.alloc(0);
      this.malformed = 0;
      this.latestAt = null;
      this.onReset?.();
    }
    this.offset = appended.offset;
    if (appended.bytes.length === 0) return;
    const bytes = Buffer.concat([this.pending, appended.bytes]);
    let start = 0;
    for (
      let end = bytes.indexOf(10);
      end !== -1;
      end = bytes.indexOf(10, start)
    ) {
      const line = bytes
        .subarray(start, end)
        .toString("utf8")
        .replace(/\r$/, "");
      start = end + 1;
      if (!line.trim()) continue;
      let event: RunEvent;
      try {
        event = eventSchema.parse(JSON.parse(line));
      } catch {
        this.malformed++;
        continue;
      }
      this.latestAt = Math.max(
        this.latestAt ?? -Infinity,
        Date.parse(event.at),
      );
      this.onEvent?.(event);
    }
    this.pending = Buffer.from(bytes.subarray(start));
  }
}
