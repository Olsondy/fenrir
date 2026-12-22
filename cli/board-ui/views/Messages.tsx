import { useLayoutEffect, useRef, useState } from "preact/hooks";
import type {
  AgentLane,
  MessageText,
  RunDetail,
  TalkItem,
  TalkMessage,
} from "../../src/board/types.js";
import { BrandMark, Icon, StatusToken } from "../components/common.js";
import { dur, hourMinute, tidyPaths } from "../lib/format.js";
import { type Translate, useT } from "../lib/i18n.js";
import {
  blocks,
  type LoadMessage,
  liveLanes,
  messageBody,
  participants,
  preview,
  sideOf,
  talkWith,
} from "../lib/talk.js";

const hues = ["#9775fa", "#4dabf7", "#ff922b", "#51cf66", "#f783ac"];
/** How close to the end the reader must be for new messages to keep scrolling. */
const followPx = 60;

function displayName(who: string, t: Translate): string {
  return who === "host" || who === "user" ? t(`owner.${who}`) : who;
}

function Face({ who, roles }: { who: string; roles: readonly string[] }) {
  const t = useT(),
    kind = who === "host" || who === "user" ? who : "agent";
  return (
    <span
      class={`face ${kind}`}
      aria-hidden="true"
      style={
        kind === "agent"
          ? { "--hue": hues[Math.max(0, roles.indexOf(who)) % hues.length] }
          : undefined
      }
    >
      {kind === "host" ? (
        <BrandMark />
      ) : (
        [...displayName(who, t)][0]?.toUpperCase()
      )}
    </span>
  );
}

function Inline({ text }: { text: string }) {
  return (
    <>
      {text
        .split(/(`[^`]+`|\*\*[^*]+\*\*)/)
        .map((part) =>
          /^`.+`$/.test(part) ? (
            <code>{part.slice(1, -1)}</code>
          ) : /^\*\*.+\*\*$/.test(part) ? (
            <b>{part.slice(2, -2)}</b>
          ) : (
            part.replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
          ),
        )}
    </>
  );
}

function Rich({ text }: { text: string }) {
  return (
    <>
      {blocks(text).map((block) => {
        if (block.kind === "gap") return <div class="gap" />;
        if (block.kind === "code") return <pre>{block.text}</pre>;
        if (block.kind === "heading")
          return (
            <h4>
              <Inline text={block.text} />
            </h4>
          );
        return (
          <div
            class={block.kind}
            style={
              block.indent ? { marginLeft: `${block.indent * 6}px` } : undefined
            }
          >
            <Inline text={block.text} />
          </div>
        );
      })}
    </>
  );
}

function Attachment({ label, text }: { label: string; text: string }) {
  return text ? (
    <details>
      <summary>{label}</summary>
      <pre>{text}</pre>
    </details>
  ) : null;
}

function MessageCard({
  message: m,
  title,
  roles,
  select,
  load,
}: {
  message: TalkMessage;
  title: string | undefined;
  roles: readonly string[];
  select: (id: string) => void;
  load: LoadMessage | null;
}) {
  const t = useT(),
    [open, setOpen] = useState(false),
    [full, setFull] = useState<MessageText | null>(null),
    [failed, setFailed] = useState(false),
    body = messageBody(m.text ?? ""),
    short = preview(body),
    agent = m.agent,
    attempt = m.attempt,
    // A sent message also carries the role instructions, so its file always has more.
    more =
      load !== null &&
      agent !== null &&
      m.text !== null &&
      (!m.complete || sideOf(m) === "sent"),
    expandable = short.cut || more;
  const toggle = () => {
    const next = !open;
    setOpen(next);
    if (!next || !more || full || !load || !agent || !attempt) return;
    setFailed(false);
    load(agent, attempt, sideOf(m)).then(setFull, () => setFailed(true));
  };
  const shown = open ? (full ? messageBody(full.text) : body) : short.text;
  return (
    <article
      class={`msg ${m.from === "host" ? "out" : "in"}${m.from === "user" ? " mine" : ""}${m.status ? ` ${m.status}` : ""}`}
    >
      <Face who={m.from} roles={roles} />
      <div class="bubble">
        <header>
          <b>{displayName(m.from, t)}</b>
          {m.kind && m.from !== "host" && <span class="vendor">{m.kind}</span>}
          <span class="to">→ {displayName(m.to, t)}</span>
          {m.kind && m.from === "host" && <span class="vendor">{m.kind}</span>}
          {m.status && (
            <StatusToken status={m.status} label={t(`task.${m.status}`)} />
          )}
          <time dateTime={m.at}>
            {m.took_ms !== null && `${dur(m.took_ms)} · `}
            {hourMinute(m.at)}
          </time>
        </header>
        {m.task && (
          <button
            type="button"
            class="about"
            onClick={() => m.task && select(m.task)}
          >
            {title ?? m.task}
          </button>
        )}
        {m.text === null && agent !== null && (
          <div class="gone">{t("talk.notSaved")}</div>
        )}
        {shown && (
          <div class={`text${open ? " open" : short.cut ? " cut" : ""}`}>
            <Rich text={shown} />
          </div>
        )}
        {open && full && (
          <div class="extra">
            <Attachment label={t("talk.attached")} text={full.attached} />
            <Attachment label={t("talk.role")} text={full.role} />
          </div>
        )}
        {open && (failed || full?.truncated) && (
          <div class="gone" role="status">
            {t(failed ? "talk.failed" : "talk.truncated")}
          </div>
        )}
        {expandable && (
          <button
            type="button"
            class="more"
            aria-expanded={open}
            onClick={toggle}
          >
            {t(open ? "talk.less" : "talk.more")}
          </button>
        )}
      </div>
    </article>
  );
}

/** What a running agent is doing now. */
function Working({
  lane,
  roles,
  now,
  select,
}: {
  lane: AgentLane;
  roles: readonly string[];
  now: number;
  select: (id: string) => void;
}) {
  const t = useT(),
    activity = lane.activities.at(-1);
  return (
    <button
      type="button"
      class="msg in working"
      onClick={() => lane.task && select(lane.task)}
    >
      <Face who={lane.role} roles={roles} />
      <span class="bubble">
        <b>{lane.role}</b>
        <span class="vendor">{lane.kind}</span>
        <span class="doing" title={activity?.summary}>
          {activity ? (
            <>
              <Icon name={activity.kind} />
              <span class={activity.kind === "message" ? "" : "mono"}>
                {tidyPaths(activity.summary)}
              </span>
            </>
          ) : (
            t("waitingFirst")
          )}
        </span>
        <time>{dur(now - Date.parse(lane.dispatched_at))}</time>
        <i class="bar" aria-hidden="true" />
      </span>
    </button>
  );
}

export function Messages({
  detail,
  select,
  now,
  load,
}: {
  detail: RunDetail;
  select: (id: string) => void;
  now: number;
  /** Null in a static export: cards show the recorded start of a message only. */
  load: LoadMessage | null;
}) {
  const t = useT(),
    [who, setWho] = useState<string | null>(null),
    box = useRef<HTMLDivElement>(null),
    follow = useRef(true),
    people = participants(detail.talk),
    roles = people.filter((name) => name !== "user"),
    // A replay may step back to before the chosen participant appeared.
    chosen = who !== null && people.includes(who) ? who : null,
    items = talkWith(detail.talk, chosen),
    working = liveLanes(detail.lanes, chosen),
    busy = new Set(liveLanes(detail.lanes).map((lane) => lane.role)),
    titles = new Map(detail.tasks.map((task) => [task.id, task.title]));
  useLayoutEffect(() => {
    const element = box.current;
    if (element && follow.current) element.scrollTop = element.scrollHeight;
  }, [items.length, working.length, chosen]);
  const render = (item: TalkItem) => {
    if (item.type === "phase")
      return (
        <div class="part" key={item.index}>
          <span>{t(`phase.${item.phase}`)}</span>
        </div>
      );
    if (item.type === "judgment")
      return (
        <button
          type="button"
          class="judgment"
          key={item.index}
          onClick={() => select(item.task)}
        >
          <StatusToken
            status={item.verdict === "needs_changes" ? "rework" : item.status}
            label={t(
              item.verdict ? `verdict.${item.verdict}` : `task.${item.status}`,
            )}
          />
          <span>{item.text ?? titles.get(item.task) ?? item.task}</span>
        </button>
      );
    return (
      <MessageCard
        key={item.index}
        message={item}
        title={item.task ? titles.get(item.task) : undefined}
        roles={roles}
        select={select}
        load={load}
      />
    );
  };
  if (!detail.talk.length)
    return <div class="muted talk-empty">{t("talk.none")}</div>;
  return (
    <div class="talk">
      {/* biome-ignore lint/a11y/useSemanticElements: a fieldset would bring its own frame. */}
      <div class="people" role="group" aria-label={t("talk.people")}>
        {[null, ...people].map((name) => (
          <button
            type="button"
            key={name ?? ""}
            aria-pressed={chosen === name}
            onClick={() => {
              follow.current = true;
              setWho(name);
            }}
          >
            {name && busy.has(name) && <i class="on" />}
            {name === null ? t("talk.all") : displayName(name, t)}
          </button>
        ))}
      </div>
      <div
        class="stream"
        ref={box}
        role="log"
        // biome-ignore lint/a11y/noNoninteractiveTabindex: a scroll area must be reachable by keyboard.
        tabIndex={0}
        aria-label={t("viewMessages")}
        onScroll={(e) => {
          const el = e.currentTarget;
          follow.current =
            el.scrollHeight - el.scrollTop - el.clientHeight < followPx;
        }}
      >
        {items.map(render)}
        {working.map((lane) => (
          <Working
            key={lane.key}
            lane={lane}
            roles={roles}
            now={now}
            select={select}
          />
        ))}
      </div>
    </div>
  );
}
