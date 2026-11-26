# Adapter recordings

These fixtures retain protocol fields from CLI output, with session ids replaced
by the same fictitious UUID and machine-specific metadata removed.

| Fixture              | CLI version | Capture                                                                        |
| -------------------- | ----------- | ------------------------------------------------------------------------------ |
| `claude-success.txt` | 2.1.332     | One-line prompt, `-p --verbose --output-format stream-json`                    |
| `claude-failure.txt` | 2.1.332     | Resume a nonexistent session; exit 1, structured result                        |
| `codex-success.txt`  | 0.171.0     | One-line prompt, `exec --json -o <file>`; includes recoverable config warnings |
| `codex-failure.txt`  | 0.171.0     | Resume a nonexistent thread; exit 1, plain stderr (no JSON output)             |
| `agy-success.txt`    | 1.5.15      | One-line prompt, `-p --output-format json`                                     |
| `agy-failure.txt`    | 1.5.15      | Unknown agent selection; exit 1, structured error                              |

Tests also construct malformed/truncated records and Codex terminal failure
events. These are guard cases, not claimed live recordings.
