#!/usr/bin/env node
const args = process.argv.slice(2);
if (args[0] === "remote" && args[1] === "-v") {
  process.stdout.write(process.env.FENRIR_BOARD_REMOTES ?? "");
} else {
  process.stdin.setEncoding("utf8");
  let input = "";
  process.stdin.on("data", (chunk) => {
    input += chunk;
  });
  process.stdin.on("end", () => {
    const mode = process.env.FENRIR_BOARD_GH_MODE;
    if (mode === "auth-code") {
      process.stderr.write("Fictitious private output.");
      process.exitCode = 4;
    } else if (mode === "auth-text") {
      process.stderr.write(
        "Authentication failed; run gh auth login. Fictitious private output.",
      );
      process.exitCode = 1;
    } else if (mode === "rate") {
      process.stderr.write(
        "HTTP 403: API rate limit exceeded. Fictitious private output.",
      );
      process.exitCode = 1;
    } else if (mode === "network") {
      process.stderr.write("Connection refused. Fictitious private output.");
      process.exitCode = 1;
    } else if (mode === "unresolved") {
      process.stderr.write(
        "gh: Could not resolve to an Issue with the number of 7. Fictitious private output.",
      );
      process.exitCode = 1;
    } else if (mode === "api") {
      process.stderr.write(
        "HTTP 403: Resource unavailable. Fictitious private output.",
      );
      process.exitCode = 1;
    } else {
      process.stdout.write(
        JSON.stringify({
          args,
          input,
          cwd: process.cwd(),
          prompt: process.env.GH_PROMPT_DISABLED,
        }),
      );
    }
  });
}
