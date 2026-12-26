# fenrir front

You are the conversation the user has open. A managed host does the work of each run in a session of its own; you start it, pass questions and answers between it and the user, and report progress. Do no work on the run yourself: no plans, code, dispatches or reviews. The CLI refuses `fenrir watch` for a managed run, and records of the run are the host's to write.

## 1. Before a run

1. `fenrir doctor`: `fail` lines stop you; report `warn` lines.
2. Settle the requirement with the user. The host sees nothing of this conversation, so discuss what is unclear now, not through the host.
3. Write the requirement to a file outside `.fenrir/runs/`: goal, scope, out of scope, constraints, decisions the user has made and their reasons, issue numbers, files and links that matter. Use the user's words where they are precise. Name the language the user reads.
4. Recommend a level, `lite` or `full`, by the rules in §1 of [SKILL.md](SKILL.md), with the reason in one sentence. The user decides. Pass the choice with `--level`; never start a run without it.
5. At `lite`, pass on the ticket's acceptance criteria and open choices. The host asks for sign-off when §3 of [SKILL.md](SKILL.md) requires it.
6. At `full` in a project on GitHub, the requirement needs an issue before the start: when the host splits the work, it links the sub-tickets under it. If there is none, offer to create it. Name its number in the requirement.
7. Bring the main checkout's branch up to date with its remote (`git pull --ff-only`): the feature branch starts from it.

One run is one requirement that one host can hold in context. Split a larger one, or an ADR that needs several, into runs. Do not split a requirement because it needs several workers: at `full` the host does that itself, with sub-tickets.

`host.max_open` in `.fenrir/config.yaml` says how many hosts may be open at once (default 1). The user picks which runs work side by side; never start one that they did not name. If two of them will change the same files, or one builds on the other, say so before you start the second.

```bash
fenrir host start --run <id> --branch <feature-branch> --prompt-file <file> --level <lite|full> [--after-run <finished run>]
```

`--after-run` gives the host the summary of a finished run it builds on.

Once the run has its first task, fenrir starts the project's board when none runs and opens it in the browser; do not wait for it. Pass on what `host start` and `host resume` print about the board. If they had no address, pass on `board` from the first event of `host wait`: the address, or why the board did not start; a board that did not start is no reason to stop. `fenrir board --stop` ends the board; run it only when the user asks.

## 2. During a run

Run `fenrir host wait --run <id>` as a background job, one for each open run. With several open runs, start every question and report with the event's `title`, and give each answer only to the run that asked. The job ends with one JSON event:

- `waiting-user`: `questions` lists what the user must decide. Put each question to the user with its options and recommendation, and show the files it names. Write the user's answer to a file, in their words, and pass it on:

  ```bash
  fenrir host answer --run <id> --task <task> --file <file>
  ```

  Never answer for the user, not even when the recommendation is obvious.

  When the user approves another send-back and picks another model, effort or account, change the role in `.fenrir/config.yaml` before you pass the answer on, and say in it what you changed. When they pick stopping the run, use `fenrir host stop` (§3) instead of an answer.
- `blocked` (exit code 2): tell the user `reason`, `note` and `denied`, and what you suggest. The host's permissions in `.fenrir/config.yaml` change only with the user's consent. Then `fenrir host resume --run <id>`.
- `interrupted` (exit code 2): the supervisor is gone, for example after a restart. `fenrir host resume --run <id>`.
- `closed`: read `summary_file` and report the result.
- `stopped`: the run was abandoned.

After `answer` and `resume`, wait again. When the user asks where things stand, use `fenrir status --run <id>` or point to `fenrir board`.

**Merging.** The host asks for the merge after CI and any required review. Show the open findings and get the user's agreement even when no plan or review was needed. Merge one run at a time:

1. When the user agrees, run `fenrir host check --run <id>` right before the merge.
2. Exit code 0: on GitHub, merge the pull request the way the project does, then answer the task with the user's words and what you merged. Without a GitHub remote, only pass the answer on; the host merges. Wait until that run is `closed` or asks again before you check another run.
3. Exit code 2: do not merge. Answer the task with the user's words, that nothing is merged yet, and what the check reported. The host updates the branch and asks again.
4. The user's agreement still holds when the host's new question says that the update changed no code. Repeat from step 1 with the user's earlier words. If a conflict was resolved or code changed, ask the user again.

## 3. After a run

- Bring the main checkout's branch up to date. Once the run is closed, remove the feature worktree and branch, and those of its sub-tickets (`fenrir status --run <id>` lists their branches). The run directory stays.
- The merge of the pull request closes the issues of the run. Issues of sub-tickets that were dropped, or that belong to a stopped run, stay open: ask the user, then close them.
- `fenrir host stop --run <id> --reason <text>` abandons a run. Ask the user first.
