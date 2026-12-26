import type { ComponentChildren } from "preact";
import { useState } from "preact/hooks";
import type { BoardSettings } from "../../src/board/types.js";
import {
  type NumberSetting,
  SETTING_RANGES,
  type SettingKey,
  type SettingsChange,
} from "../../src/config/settings.js";
import { useT } from "../lib/i18n.js";
import type { RowState } from "../lib/role-models.js";
import { argLines, parseSetting } from "../lib/settings.js";

function Row({
  label,
  children,
}: {
  label: string;
  children: ComponentChildren;
}) {
  return (
    <div class="st-row">
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

function None() {
  return <span class="st-none">{useT()("settings.none")}</span>;
}

function DefaultTag() {
  return <span class="st-def">{useT()("settings.default")}</span>;
}

/** Launch args, folded because a permission list can be very long. */
function Args({ args }: { args: readonly string[] }) {
  const t = useT();
  if (!args.length) return <None />;
  return (
    <details class="st-fold">
      <summary>{t("settings.args", { n: args.length })}</summary>
      <ol>
        {argLines(args).map(({ text, nested }, index) => (
          <li key={index} class={nested ? "nested" : undefined}>
            {text}
          </li>
        ))}
      </ol>
    </details>
  );
}

/** Buttons for a few values: one click saves. */
function Choice<T extends number | boolean>({
  label,
  value,
  options,
  onChoose,
}: {
  label: string;
  value: T;
  options: readonly { value: T; text: string }[];
  onChoose: (value: T) => void;
}) {
  return (
    // biome-ignore lint/a11y/useSemanticElements: A fieldset cannot be laid out as one inline segment.
    <div class="rm-seg" role="group" aria-label={label}>
      {options.map((option) => (
        <button
          key={option.text}
          type="button"
          aria-pressed={option.value === value}
          onClick={() => {
            if (option.value !== value) onChoose(option.value);
          }}
        >
          {option.text}
        </button>
      ))}
    </div>
  );
}

/** A number typed by the user: Enter or leaving the field saves, Esc takes it back. */
function NumberField({
  setting,
  label,
  value,
  busy,
  onChoose,
}: {
  setting: NumberSetting;
  label: string;
  value: number;
  busy: boolean;
  onChoose: (value: number) => void;
}) {
  const t = useT(),
    [draft, setDraft] = useState<string | null>(null),
    [bad, setBad] = useState(false),
    hint = `st-hint-${setting}`,
    reset = () => {
      setDraft(null);
      setBad(false);
    },
    commit = () => {
      // While one save runs, the text stays and the next Enter or blur saves it.
      if (draft === null || busy) return;
      const next = parseSetting(setting, draft);
      if (next === null) return setBad(true);
      reset();
      if (next !== value) onChoose(next);
    };
  return (
    <>
      <input
        type="text"
        inputMode="numeric"
        class="st-num"
        aria-label={label}
        aria-invalid={bad}
        aria-describedby={bad ? hint : undefined}
        value={draft ?? String(value)}
        onInput={(event) => {
          setDraft(event.currentTarget.value);
          setBad(false);
        }}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === "Enter") commit();
          else if (event.key === "Escape" && draft !== null) {
            // Only the text goes back; the next Esc closes the panel.
            event.stopPropagation();
            reset();
          }
        }}
      />
      {bad && (
        <span class="st-bad" id={hint} role="alert">
          {t("settings.range", SETTING_RANGES[setting])}
        </span>
      )}
    </>
  );
}

const numbers = (setting: NumberSetting) => {
  const { min, max } = SETTING_RANGES[setting];
  return Array.from({ length: max - min + 1 }, (_, index) => ({
    value: min + index,
    text: String(min + index),
  }));
};

/** Everything but models, efforts and accounts. What has no border is changed in the file. */
export function Configuration({
  settings,
  rows,
  onSave,
}: {
  settings: BoardSettings;
  rows: Partial<Record<SettingKey, RowState<SettingsChange>>>;
  onSave: (setting: SettingKey, change: SettingsChange) => void;
}) {
  const t = useT(),
    unset = (key: string) => settings.defaults.includes(key);

  const editable = (setting: SettingKey, control: ComponentChildren) => {
    const state = rows[setting];
    return (
      <div class="st-row" key={setting}>
        <dt>{t(`settings.${setting}`)}</dt>
        <dd>
          {control}
          {unset(setting) && <DefaultTag />}
        </dd>
        {state?.phase === "saving" ? (
          <span class="rm-st" role="status">
            {t("roleModels.saving")}
          </span>
        ) : state?.phase === "saved" ? (
          <span class="rm-st saved" role="status">
            ✓ {t("roleModels.saved")}
          </span>
        ) : (
          <span class="rm-when">{t(`settings.when.${setting}`)}</span>
        )}
        {state?.phase === "error" && (
          <div class="rm-note err" role="alert">
            <span>
              {t("roleModels.failed")}
              {state.message && `: ${state.message}`}
            </span>
            <button
              type="button"
              class="rm-retry"
              onClick={() => onSave(setting, state.wanted)}
            >
              {t("roleModels.retry")}
            </button>
          </div>
        )}
        {state?.phase === "conflict" && (
          <div class="rm-note conflict" role="status">
            {t("roleModels.conflict")}
          </div>
        )}
      </div>
    );
  };
  const choice = (setting: NumberSetting) =>
    editable(
      setting,
      <Choice
        label={t(`settings.${setting}`)}
        value={Number(settings.values[setting])}
        options={numbers(setting)}
        onChoose={(value) => onSave(setting, { [setting]: value })}
      />,
    );
  const field = (setting: NumberSetting) =>
    editable(
      setting,
      <NumberField
        setting={setting}
        label={t(`settings.${setting}`)}
        value={Number(settings.values[setting])}
        busy={rows[setting]?.phase === "saving"}
        onChoose={(value) => onSave(setting, { [setting]: value })}
      />,
    );
  const section = (
    id: string,
    title: string,
    children: ComponentChildren,
    vendor?: string,
  ) => (
    <section aria-labelledby={`st-${id}`}>
      <div class="rm-section">
        <h3 id={`st-${id}`}>{title}</h3>
        {vendor && <span class="vendor">{vendor}</span>}
      </div>
      {children}
    </section>
  );
  return (
    <>
      {settings.host_launch_args
        ? section(
            "host",
            t("owner.host"),
            <dl class="st-list">
              {choice("host.max_open")}
              {field("host.max_turns")}
              <Row label={t("settings.launchArgs")}>
                <Args args={settings.host_launch_args} />
              </Row>
            </dl>,
            // The only kind a managed host can have (ADR 0009).
            "claude",
          )
        : section(
            "host",
            t("owner.host"),
            <p class="st-empty">{t("settings.noHost")}</p>,
          )}
      {section(
        "sub",
        t("settings.subTickets"),
        <dl class="st-list">
          {choice("sub_tickets.max_parallel")}
          {field("sub_tickets.max_count")}
        </dl>,
      )}
      {section(
        "review",
        t("settings.review"),
        <dl class="st-list">{choice("review.max_cycles")}</dl>,
      )}
      {section(
        "board",
        t("settings.board"),
        <dl class="st-list">
          {editable(
            "board.auto_start",
            <Choice
              label={t("settings.board.auto_start")}
              value={settings.values["board.auto_start"] === true}
              options={[
                { value: true, text: t("settings.on") },
                { value: false, text: t("settings.off") },
              ]}
              onChoose={(value) =>
                onSave("board.auto_start", { "board.auto_start": value })
              }
            />,
          )}
        </dl>,
      )}
      {section(
        "roles",
        t("roleModels.roles"),
        settings.roles.map((role) => (
          <div class="st-item" key={role.name}>
            <div class="rm-who">
              <b>{role.name}</b>
              <span class="vendor">{role.kind}</span>
              {role.plan_partner && (
                <span class="st-duty">{t("settings.planPartner")}</span>
              )}
              {role.reviewer && (
                <span class="st-duty">{t("settings.review")}</span>
              )}
            </div>
            <dl class="st-list">
              <Row label={t("settings.instructions")}>
                {role.instructions ?? (
                  <>
                    {role.packet}
                    <span class="st-none">{t("settings.builtIn")}</span>
                  </>
                )}
              </Row>
              <Row label={t("settings.launchArgs")}>
                <Args args={role.launch_args} />
              </Row>
            </dl>
          </div>
        )),
      )}
      {section(
        "agents",
        t("settings.programs"),
        settings.agents.map((agent) => (
          <div class="st-item" key={agent.kind}>
            <div class="rm-who">
              <b>{agent.kind}</b>
            </div>
            <dl class="st-list">
              <Row label={t("settings.command")}>
                {agent.command}
                {unset(`agents.${agent.kind}.command`) && <DefaultTag />}
              </Row>
              <Row label={t("settings.models")}>
                {agent.models.length ? agent.models.join(", ") : <None />}
              </Row>
            </dl>
          </div>
        )),
      )}
      {section(
        "skills",
        t("settings.skills"),
        settings.skills.length ? (
          settings.skills.map((skill) => (
            <div class="st-item" key={skill.name}>
              <div class="rm-who">
                <b>{skill.name}</b>
              </div>
              <dl class="st-list">
                <Row label={t("settings.source")}>{skill.source}</Row>
                <Row label={t("settings.fallback")}>{skill.fallback}</Row>
              </dl>
            </div>
          ))
        ) : (
          <p class="st-empty">
            <None />
          </p>
        ),
      )}
    </>
  );
}
