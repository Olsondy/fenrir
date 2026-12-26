import type { FlowStep, RunDetail } from "../../src/board/types.js";
import { ago, ownerName, short, tidyPaths } from "../lib/format.js";
import type { Translate } from "../lib/i18n.js";

const phases = ["plan", "signoff", "build", "review", "ci", "merge"];
export function caption(
  d: RunDetail,
  now: number,
  t: Translate,
): { step: string; text: string; waiting?: boolean } {
  const s = d.summary,
    idx = s.phase ? phases.indexOf(s.phase) : -1,
    step =
      idx >= 0
        ? `${String(idx + 1).padStart(2, "0")} ${t(`phase.${s.phase}`)}`
        : "";
  if (s.waiting.length)
    return {
      step,
      waiting: true,
      text: t("cap.waiting", {
        list: s.waiting.map((w) => w.title).join(" · "),
      }),
    };
  if (s.host?.state === "preparing" || s.host?.state === "interrupted")
    return { step, text: t(`host.${s.host.state}`) };
  const live = d.lanes.filter(
    (l) => l.status === "running" || l.status === "starting",
  );
  const l = live.at(-1);
  if (l) {
    const a = l.activities.at(-1);
    return {
      step,
      text: a
        ? t("cap.activity", {
            role: l.role,
            kind: l.kind,
            verb: t(`verb.${a.kind}`),
            what: short(tidyPaths(a.summary), 90),
          })
        : t("cap.started", { role: l.role, kind: l.kind }),
    };
  }
  const running = d.tasks.find((x) => x.status === "running");
  if (running)
    return {
      step,
      text: t("cap.working", {
        owner: ownerName(running.owner, t),
        title: running.title,
      }),
    };
  if (s.status === "done")
    return {
      step,
      text: s.counts.total
        ? t("cap.allDone", { n: s.counts.total })
        : t("cap.agentsDone", { n: s.lanes }),
    };
  return {
    step,
    text: s.updated_at
      ? t("cap.last", { when: ago(s.updated_at, now, t) })
      : t("cap.nothing"),
  };
}
export function stepText(
  st: FlowStep,
  t: Translate,
  detail: RunDetail,
): string {
  const title = (id?: string) =>
      detail.tasks.find((x) => x.id === id)?.title || id || "—",
    task = title(st.task),
    kind = st.kind || "agent";
  switch (st.type) {
    case "task.added":
      return t("step.added", {
        task: st.title || task,
        owner: ownerName(st.owner ?? "", t),
      });
    case "task.status":
      if (st.verdict === "needs_changes") return t("step.returned", { task });
      if (st.verdict === "passed") return t("step.passed", { task });
      if (st.status === "rework")
        return st.by
          ? t("step.reworkBy", { by: title(st.by), task })
          : t("step.rework", { task });
      return t("step.status", { task, status: t(`task.${st.status}`) });
    case "agent.dispatched":
      return t(st.resumed ? "step.resumed" : "step.dispatched", { kind, task });
    case "agent.exited":
      return t(st.status === "succeeded" ? "step.exitOk" : "step.exitFail", {
        kind,
        task,
      });
    case "phase.marked":
      return t("step.phase", { phase: t(`phase.${st.phase}`) });
    default:
      return st.type;
  }
}
export function flowSteps(d: RunDetail): FlowStep[] {
  return d.flow_steps || [];
}
export function replayCaption(
  d: RunDetail,
  step: number,
  t: Translate,
  now: number,
): { step: string; text: string; note: string | null; waiting?: boolean } {
  const cap = caption(d, now, t),
    st = flowSteps(d)[step - 1];
  return st
    ? { step: cap.step, text: stepText(st, t, d), note: st.note || null }
    : { step: cap.step, text: t("step.start"), note: null };
}
