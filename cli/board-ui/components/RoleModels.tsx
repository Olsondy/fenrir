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
  pickShown,
  readWriteToken,
  revisionChain,
  rowsForNewFile,
  saveConfig,
} from "../lib/role-models.js";
import { Icon } from "./common.js";

/** Read once: the live server embeds it; a static snapshot has none and stays read-only. */
const writeToken =
  typeof document === "undefined" ? null : readWriteToken(document);

/** How long the saved check stays on a row. */
const SAVED_MS = 2000;

/** The row key of the managed host. No role has an empty name. */
const HOST = "";

/** A copy of `rows` without `key`. */
function without<T>(rows: Record<string, T>, key: string): Record<string, T> {
  const { [key]: _, ...rest } = rows;
  return rest;
}

type RowState =
  | { phase: "saving" }
  | { phase: "saved" }
  | { phase: "conflict" }
  | { phase: "error"; wanted: ConfigChange; message: string };

/** Opens the panel; goes first in the header tools. */
export function ModelsButton({ onOpen }: { onOpen: () => void }) {
  const t = useT();
  return (
    <button
      type="button"
      class="tool"
      aria-haspopup="dialog"
      onClick={(event) => {
        // Safari does not focus a clicked button; the panel returns focus here.
        event.currentTarget.focus();
        onOpen();
      }}
    >
      <Icon name="sliders" />
      {t("roleModels.title")}
    </button>
  );
}

/** An icon whose text shows on hover and on keyboard focus. */
function Info({ text }: { text: string }) {
  return (
    <button type="button" class="rm-info" aria-label={text}>
      ⓘ
      <span class="rm-tip" aria-hidden="true">
        {text}
      </span>
    </button>
  );
}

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
  state: RowState | undefined;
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

/**
 * The panel with the model and effort of the managed host and every role, and
 * the account of a role whose vendor has homes on this computer; editable on the live board. It stays mounted while closed, so that a save
 * that fails after closing is still shown when it opens again.
 */
export function RoleModels({
  config,
  open: shownPanel,
  onClose,
}: {
  config: BoardRoleConfig;
  open: boolean;
  onClose: () => void;
}) {
  const t = useT(),
    [latest, setLatest] = useState<BoardRoleConfig | null>(null),
    [rows, setRows] = useState<Record<string, RowState>>({}),
    [menu, setMenu] = useState<string | null>(null),
    dialog = useRef<HTMLDivElement>(null),
    queue = useRef<Promise<void>>(Promise.resolve()),
    [revisions] = useState(revisionChain),
    shown = pickShown(config, latest);
  // A newer file from the server replaces whatever this page last saved.
  // It also clears errors and conflicts, which were about the file before it.
  useEffect(() => {
    setLatest(null);
    setRows(rowsForNewFile);
  }, [config.revision]);
  useEffect(() => {
    if (menu === null) return;
    const close = () => setMenu(null);
    document.addEventListener("click", close);
    return () => document.removeEventListener("click", close);
  }, [menu]);
  useEffect(() => {
    if (!shownPanel) return;
    const opener = document.activeElement;
    dialog.current?.focus();
    return () => {
      setMenu(null);
      if (opener instanceof HTMLElement) opener.focus();
    };
  }, [shownPanel]);
  if (!shownPanel) return null;

  const setRow = (key: string, state: RowState) =>
    setRows((all) => ({ ...without(all, key), [key]: state }));
  const save = (key: string, change: ConfigChange | null) => {
    const seen = shown.revision,
      token = writeToken;
    if (!change || !token || !seen || rows[key]?.phase === "saving") return;
    setRow(key, { phase: "saving" });
    // One at a time: each save changes the revision that the next one must name.
    queue.current = queue.current.then(async () => {
      const revision = revisions.current(seen),
        result = await saveConfig(
          key === HOST ? "host" : { role: key },
          change,
          revision,
          token,
        );
      // Success and conflict both carry the file as it is now.
      if (result.config) {
        setLatest(result.config);
        if (result.config.revision)
          revisions.now(
            result.config.revision,
            result.ok ? revision : undefined,
          );
      }
      if (result.ok) {
        setRow(key, { phase: "saved" });
        setTimeout(
          () =>
            setRows((all) =>
              all[key]?.phase === "saved" ? without(all, key) : all,
            ),
          SAVED_MS,
        );
      } else if (result.status === 409) {
        setRow(key, { phase: "conflict" });
      } else {
        setRow(key, {
          phase: "error",
          wanted: change,
          message: result.message,
        });
      }
    });
  };
  const row = (key: string, entry: BoardRoleEntry) => (
    <Row
      key={key}
      entry={entry}
      name={key === HOST ? t("owner.host") : entry.name}
      heading={
        key === HOST ? null : (
          <>
            <b>{entry.name}</b>
            <span class="vendor">{entry.kind}</span>
          </>
        )
      }
      state={rows[key]}
      editable={writeToken !== null}
      open={menu === key}
      onToggle={() => setMenu(menu === key ? null : key)}
      onSave={(change) => save(key, change)}
    />
  );
  return (
    <div
      class="sheet-wrap open"
      role="dialog"
      aria-modal="true"
      aria-labelledby="rm-title"
      tabIndex={-1}
      ref={dialog}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        // An open menu closes first, also when the focus has moved out of it.
        if (menu !== null) setMenu(null);
        else onClose();
      }}
    >
      <div class="sheet rm-sheet">
        <div class="rm-head">
          <h2 id="rm-title">{t("roleModels.title")}</h2>
          <Info
            text={t("roleModels.scope", {
              file: shown.path ?? ".fenrir/config.yaml",
            })}
          />
          <button
            type="button"
            class="x"
            aria-label={t("roleModels.close")}
            onClick={onClose}
          >
            ×
          </button>
        </div>
        {shown.status !== "ok" ? (
          <p class="rm-empty" title={shown.error ?? undefined}>
            {t(
              shown.status === "missing"
                ? "roleModels.missing"
                : "roleModels.invalid",
            )}
          </p>
        ) : (
          <>
            {shown.host && (
              <section aria-labelledby="rm-host">
                <div class="rm-section">
                  <h3 id="rm-host">{t("owner.host")}</h3>
                  <span class="vendor">{shown.host.kind}</span>
                  <Info text={t("roleModels.hostCost")} />
                  <span class="rm-when">{t("roleModels.whenHost")}</span>
                </div>
                <ul class="rm-list">{row(HOST, shown.host)}</ul>
              </section>
            )}
            <section aria-labelledby="rm-roles">
              <div class="rm-section">
                <h3 id="rm-roles">{t("roleModels.roles")}</h3>
                <span class="rm-when">{t("roleModels.whenRole")}</span>
              </div>
              <ul class="rm-list">
                {shown.roles.map((entry) => row(entry.name, entry))}
              </ul>
            </section>
          </>
        )}
      </div>
    </div>
  );
}
