# Adapter recordings

These fixtures retain protocol fields from CLI output, with session ids replaced
by the same fictitious UUID and machine-specific metadata removed.

| Fixture                | CLI version | Capture                                                                        |
| ---------------------- | ----------- | ------------------------------------------------------------------------------ |
| `claude-success.txt`   | 2.1.332     | One-line prompt, `-p --verbose --output-format stream-json`                    |
| `claude-failure.txt`   | 2.1.332     | Resume a nonexistent session; exit 1, structured result                        |
| `claude-activity.txt`  | 2.1.327     | `-p --verbose --output-format stream-json`; `Read` + `PowerShell` tool calls   |
| `codex-success.txt`    | 0.171.0     | One-line prompt, `exec --json -o <file>`; includes recoverable config warnings |
| `codex-failure.txt`    | 0.171.0     | Resume a nonexistent thread; exit 1, plain stderr (no JSON output)             |
| `codex-activity.txt`   | 0.173.0     | `exec --json`; sandboxed command failures and an MCP tool call                 |
| `agy-json-success.txt` | 1.5.15      | One-line prompt, `-p --output-format json`                                     |
| `agy-json-failure.txt` | 1.5.15      | Unknown agent selection; exit 1, structured error                              |
| `agy-success.txt`      | 1.5.23      | `-p --output-format stream-json`; `read_file` and a response                   |
| `agy-command.txt`      | 1.5.23      | `-p --output-format stream-json`; `run_command` and a response                 |
| `agy-failure.txt`      | 1.5.23      | `-p --output-format stream-json`; unknown agent, exit 1                        |
| `claude-usage.txt`     | 2.1.327     | Recorded init, assistant usage and result usage                                |
| `codex-usage.txt`      | 0.173.0     | Fresh and resumed turn usage totals                                            |
| `agy-usage.txt`        | 1.5.23      | Step usage deltas followed by a session result total                           |

Tests also construct malformed/truncated records and Codex terminal failure
events. These are guard cases, not claimed live recordings.
