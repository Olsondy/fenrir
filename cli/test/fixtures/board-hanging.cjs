const { writeFileSync } = require("node:fs");
process.once("message", ({ file }) => {
  writeFileSync(file, String(process.pid));
  process.on("SIGTERM", () => {});
  setInterval(() => {}, 1000);
});
