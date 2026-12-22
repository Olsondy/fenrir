import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { AgentRecord } from "../run/store.js";
import { bundledSkillDir } from "../skills/paths.js";
import { attemptKeyOf, probeCommands, type Wake } from "./rules.js";
import type { HostRecord } from "./state.js";

export function requirementFile(run: string): string {
  return `.fenrir/runs/${run}/requirement.md`;
}

export function summaryFile(run: string): string {
  return `.fenrir/runs/${run}/summary.md`;
}

function probe(host: HostRecord): string {
  const commands = probeCommands(host.run, host.branch);
  return [
    "This turn only checks that you can work here. Run these commands exactly as written, each as its own shell call:",
    ...commands.map((command) => `\n    ${command}`),
    '\nDo nothing else. If one is refused, do not look for another way. Then answer "checked".',
  ].join("\n");
}

/** The host's rules and the requirement, in one message so that no file outside the project is read. */
async function brief(host: HostRecord, requirement: string): Promise<string> {
  const skill = bundledSkillDir("fenrir");
  const read = (path: string) => readFile(join(skill, path), "utf8");
  const [managed, rules, card] = await Promise.all([
    read("managed-host.md"),
    read("SKILL.md"),
    read("templates/task-card.md"),
  ]);
  const facts = [
    `- Run id: ${host.run}`,
    `- Feature branch: ${host.branch} (worktree .worktree/${host.branch})`,
    `- Main checkout's branch: ${host.base}`,
    `- Requirement: ${requirementFile(host.run)}, repeated below`,
    ...(host.after_run
      ? [
          `- This builds on run ${host.after_run}. Read ${summaryFile(host.after_run)}; read nothing else of that run.`,
        ]
      : []),
  ];
  return [
    managed.trim(),
    // The front matter addresses the skill loader, not the host.
    `<fenrir-skill>\n${rules.replace(/^---\r?\n[\s\S]*?\n---\r?\n/, "").trim()}\n</fenrir-skill>`,
    `<file path="templates/task-card.md">\n${card.trim()}\n</file>`,
    `# This run\n\n${facts.join("\n")}`,
    `<requirement>\n${requirement.trim()}\n</requirement>`,
  ].join("\n\n");
}

function agentNews(run: string, agents: readonly AgentRecord[]): string[] {
  return agents.map(
    (agent) =>
      `Agent ${attemptKeyOf(agent)} exited:\n${JSON.stringify({
        run,
        agent: agent.name,
        role: agent.role,
        kind: agent.kind,
        task: agent.task ?? null,
        exit_code: agent.exit_code,
        status: agent.status,
        session_id: agent.session_id,
        final_message_file: agent.final_message_file,
        log: agent.log,
      })}`,
  );
}

function answerNews(host: HostRecord): string[] {
  return host.answers.map(
    ({ task, text }) =>
      `The user answered task ${task}. Their words:\n<answer>\n${text.trim()}\n</answer>`,
  );
}

export async function wakePrompt(
  host: HostRecord,
  wake: Wake,
  requirement: string,
): Promise<string> {
  switch (wake.why) {
    case "probe":
      return probe(host);
    case "brief":
      return brief(host, requirement);
    case "news":
      return [
        ...agentNews(host.run, wake.agents),
        ...answerNews(host),
        "Continue.",
      ].join("\n\n");
    case "resumed":
      return [
        `The run was interrupted and continues now. Your last turn may have stopped halfway, and permissions may have changed. Check fenrir status --run ${host.run} and the worktree before you repeat anything.`,
        ...agentNews(host.run, wake.agents),
        ...answerNews(host),
        "Continue.",
      ].join("\n\n");
    case "checks": {
      const { pr } = wake.facts;
      const checks = pr?.checks ?? [];
      return [
        `The checks of pull request #${pr?.number} (${pr?.url}) for commit ${pr?.head} finished:`,
        checks.length > 0
          ? checks.map((check) => `- ${check.name}: ${check.result}`).join("\n")
          : "- GitHub reports no checks for this commit.",
        "Continue.",
      ].join("\n\n");
    }
    case "reminder":
      return `You ended your turn, but nothing is pending and the run cannot close yet. Missing:\n${wake.gaps.map((gap) => `- ${gap}`).join("\n")}\n\nContinue. If a missing permission stops you, say which one and end your turn.`;
  }
}
