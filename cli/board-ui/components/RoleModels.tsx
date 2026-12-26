import type { ComponentChildren } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import type { BoardRoleConfig, BoardRoleEntry } from "../../src/board/types.js";
import { useT } from "../lib/i18n.js";
import {
  type ConfigChange,
  homeChange,
  homeChoice,
  levelChange,
  levelChoice,
  menuGroups,
  modelChange,
  parseModelInput,
  type RowState,
} from "../lib/role-models.js";
import { Info } from "./common.js";

/** The menu under a model: configured, listed and used models, the default and free text. */
function ModelMenu({
  entry,
  name,
  onChoose,
  onClose,
}: {
  entry: BoardRoleEntry;
  name: string;
  onChoose: (model: string | null) => void;
  onClose: () => void;
}) {
  const t = useT(),
    { configured, listed, used } = menuGroups(entry),
    [hint, setHint] = useState(""),
    menu = useRef<HTMLDivElement>(null);
  useEffect(() => {
    menu.current?.scrollIntoView({ block: "nearest" });
    menu.current?.querySelector("button")?.focus();
  }, []);
  const option = (model: string | null) => (
    <li key={model ?? ""}>
      <button
        type="button"
        {...(model === null ? { class: "rm-default" } : {})}
        {...(entry.model === model ? { "aria-current": "true" as const } : {})}
        onClick={() => onChoose(model)}
      >
        {model ?? t("roleModels.default")}
      </button>
    </li>
  );
  const group = (title: string, models: string[]) =>
    models.length > 0 && (
      <>
        <li class="rm-group">{title}</li>
        {models.map(option)}
      </>
    );
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: Esc closes the menu from any control inside it.
    <div
      class="rm-menu"
      ref={menu}
      onClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        // Only the menu closes, not the panel around it.
        event.stopPropagation();
        onClose();
      }}
    >
      <ul aria-label={t("roleModelAria", { role: name })}>
        {group(t("roleModels.configured"), configured)}
        {group(t("roleModels.listed", { kind: entry.kind }), listed)}
        {group(t("roleModels.used"), used)}
        {option(null)}
      </ul>
      <input
        type="text"
        class="rm-other"
        placeholder={t("roleModels.other")}
        aria-label={t("roleModels.otherAria")}
        onKeyDown={(event) => {
          if (event.key !== "Enter") return;
          // Choosing moves the focus to the model button; the same Enter would click it.
          event.preventDefault();
          const parsed = parseModelInput(event.currentTarget.value);
          if (!parsed.ok) setHint(t(`roleModels.bad.${parsed.error}`));
          else if (parsed.model !== null) onChoose(parsed.model);
        }}
      />
      <div class="rm-hint" aria-live="polite">
        {hint}
      </div>
    </div>
  );
}

function Row({
  entry,
  name,
  heading,
  state,
  editable,
  open,
  onToggle,
  onSave,
}: {
  entry: BoardRoleEntry;
  /** What the controls are called for a screen reader. */
  name: string;
  /** Null when the group's heading already names the row. */
  heading: ComponentChildren;
  state: RowState<ConfigChange> | undefined;
  editable: boolean;
  open: boolean;
  onToggle: () => void;
  onSave: (change: ConfigChange | null) => void;
}) {
  const t = useT(),
    pick = useRef<HTMLButtonElement>(null),
    level = levelChoice(entry),
    home = homeChoice(entry),
    label = entry.model ?? t("roleModels.default"),
    readOnly = editable ? undefined : t("roleModels.readOnly"),
    vendorDecides = t("roleModels.vendorDecides", { kind: entry.kind });
  return (
    <li class="rm-row">
      {(heading || state?.phase === "saving" || state?.phase === "saved") && (
        <div class="rm-who">
          {heading}
          {state?.phase === "saving" && (
            <span class="rm-st" role="status">
              {t("roleModels.saving")}
            </span>
          )}
          {state?.phase === "saved" && (
            <span class="rm-st saved" role="status">
              ✓ {t("roleModels.saved")}
            </span>
          )}
        </div>
      )}
      <div class="rm-ctl" title={readOnly}>
        <span class="rm-label">{t("roleModels.model")}</span>
        <div class="rm-slot">
          <button
            type="button"
            ref={pick}
            class={`rm-pick${entry.model ? "" : " default"}`}
            aria-expanded={open}
            aria-label={t("roleModelPick", { role: name, model: label })}
            title={entry.model ?? vendorDecides}
            disabled={!editable || entry.locked_by_launch_args}
            onClick={(event) => {
              event.stopPropagation();
              onToggle();
            }}
          >
            <span class="rm-name">{label}</span>
            {editable && !entry.locked_by_launch_args && (
              <span class="rm-caret" aria-hidden="true">
                ▾
              </span>
            )}
          </button>
          {entry.locked_by_launch_args && (
            <Info text={t("roleModels.locked")} />
          )}
          {open && (
            <ModelMenu
              entry={entry}
              name={name}
              onChoose={(model) => {
                pick.current?.focus();
                onToggle();
                onSave(modelChange(entry, model));
              }}
              onClose={() => {
                pick.current?.focus();
                onToggle();
              }}
            />
          )}
        </div>
      </div>
      <div class="rm-ctl" title={readOnly}>
        <span class="rm-label">{t("roleModels.level")}</span>
        <div class="rm-slot">
          {/* biome-ignore lint/a11y/useSemanticElements: A fieldset cannot be laid out as one inline segment. */}
          <div
            class="rm-seg"
            role="group"
            aria-label={t("roleModels.levelAria", { role: name })}
          >
            {level.options.map((option) => (
              <button
                key={option ?? ""}
                type="button"
                // A locked level that fenrir cannot read is not the default.
                aria-pressed={
                  option === level.current && !(level.locked && option === null)
                }
                title={option === null ? vendorDecides : undefined}
                disabled={!editable || level.locked}
                onClick={() => onSave(levelChange(entry, option))}
              >
                {option ?? t("roleModels.default")}
              </button>
            ))}
          </div>
          {level.locked ? (
            <Info text={t("roleModels.locked")} />
          ) : (
            level.in_model && <Info text={t("roleModels.levelInModel")} />
          )}
        </div>
      </div>
      {home && (
        <div class="rm-ctl" title={readOnly}>
          <span class="rm-label">{t("roleModels.home")}</span>
          <div class="rm-slot">
            {/* biome-ignore lint/a11y/useSemanticElements: A fieldset cannot be laid out as one inline segment. */}
            <div
              class="rm-seg"
              role="group"
              aria-label={t("roleModels.homeAria", { role: name })}
            >
              {home.options.map((option) => (
                <button
                  key={option ?? ""}
                  type="button"
                  class={
                    home.missing && option === home.current ? "gone" : undefined
                  }
                  aria-pressed={option === home.current}
                  disabled={!editable}
                  onClick={() => onSave(homeChange(entry, option))}
                >
                  {option ?? t("roleModels.default")}
                </button>
              ))}
            </div>
            <Info text={t("roleModels.homeSessions")} />
          </div>
        </div>
      )}
      {home?.missing && (
        <div class="rm-note err" role="status">
          {t("roleModels.homeMissing", { home: home.current ?? "" })}
        </div>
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
            onClick={() => onSave(state.wanted)}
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
    </li>
  );
}

/** The model and effort of the managed host and every role, and a role's account. */
export function RoleModels({
  config,
  host,
  roles,
  editable,
  menu,
  setMenu,
  onSave,
}: {
  config: BoardRoleConfig;
  /** What the host's row and the roles' rows show about their last save. */
  host: RowState<ConfigChange> | undefined;
  roles: Record<string, RowState<ConfigChange>>;
  editable: boolean;
  /** The row whose model menu is open. */
  menu: string | null;
  setMenu: (row: string | null) => void;
  onSave: (target: { role: string } | "host", change: ConfigChange) => void;
}) {
  const t = useT();
  const row = (target: { role: string } | "host", entry: BoardRoleEntry) => {
    // No role has an empty name.
    const key = target === "host" ? "" : target.role;
    return (
      <Row
        key={key}
        entry={entry}
        name={target === "host" ? t("owner.host") : entry.name}
        heading={
          target === "host" ? null : (
            <>
              <b>{entry.name}</b>
              <span class="vendor">{entry.kind}</span>
            </>
          )
        }
        state={target === "host" ? host : roles[target.role]}
        editable={editable}
        open={menu === key}
        onToggle={() => setMenu(menu === key ? null : key)}
        onSave={(change) => {
          if (change) onSave(target, change);
        }}
      />
    );
  };
  return (
    <>
      {config.host && (
        <section aria-labelledby="rm-host">
          <div class="rm-section">
            <h3 id="rm-host">{t("owner.host")}</h3>
            <span class="vendor">{config.host.kind}</span>
            <Info text={t("roleModels.hostCost")} />
            <span class="rm-when">{t("roleModels.whenHost")}</span>
          </div>
          <ul class="rm-list">{row("host", config.host)}</ul>
        </section>
      )}
      <section aria-labelledby="rm-roles">
        <div class="rm-section">
          <h3 id="rm-roles">{t("roleModels.roles")}</h3>
          <span class="rm-when">{t("roleModels.whenRole")}</span>
        </div>
        <ul class="rm-list">
          {config.roles.map((entry) => row({ role: entry.name }, entry))}
        </ul>
      </section>
    </>
  );
}
