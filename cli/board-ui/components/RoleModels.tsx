import { useEffect, useRef, useState } from "preact/hooks";
import type { BoardRoleConfig, BoardRoleEntry } from "../../src/board/types.js";
import { useT } from "../lib/i18n.js";
import {
  menuGroups,
  parseModelInput,
  pickShown,
  rowsForNewFile,
  saveConfig,
} from "../lib/role-models.js";

/** How long the saved check stays on a row. */
const SAVED_MS = 2000;

/** A copy of `rows` without `role`. */
function without<T>(rows: Record<string, T>, role: string): Record<string, T> {
  const { [role]: _, ...rest } = rows;
  return rest;
}

type RowState =
  | { phase: "saving" }
  | { phase: "saved" }
  | { phase: "conflict" }
  | { phase: "error"; wanted: string | null; message: string };

/** The menu under a role's model chip: candidates, the vendor default and free text. */
function ModelMenu({
  entry,
  onChoose,
  onClose,
}: {
  entry: BoardRoleEntry;
  onChoose: (model: string | null) => void;
  onClose: () => void;
}) {
  const t = useT(),
    { configured, used } = menuGroups(entry),
    [hint, setHint] = useState(""),
    first = useRef<HTMLButtonElement>(null);
  useEffect(() => first.current?.focus(), []);
  const option = (model: string | null, index: number) => (
    <li>
      <button
        {...(index === 0 ? { ref: first } : {})}
        type="button"
        {...(model === null ? { class: "rm-default" } : {})}
        {...(entry.model === model ? { "aria-current": "true" as const } : {})}
        onClick={() => onChoose(model)}
      >
        {model ?? t("vendorDefault")}
      </button>
    </li>
  );
  let index = 0;
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: Esc closes the menu from any control inside it.
    <div
      class="rm-menu"
      onClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        if (event.key === "Escape") onClose();
      }}
    >
      <ul aria-label={t("roleModelAria", { role: entry.name })}>
        {configured.length > 0 && (
          <li class="rm-group">{t("roleModels.configured")}</li>
        )}
        {configured.map((model) => option(model, index++))}
        {used.length > 0 && <li class="rm-group">{t("roleModels.used")}</li>}
        {used.map((model) => option(model, index++))}
        {option(null, index++)}
      </ul>
      <input
        type="text"
        class="rm-other"
        placeholder={t("roleModels.other")}
        aria-label={t("roleModels.otherAria")}
        onKeyDown={(event) => {
          if (event.key !== "Enter") return;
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
  state,
  editable,
  open,
  onToggle,
  onChoose,
}: {
  entry: BoardRoleEntry;
  state: RowState | undefined;
  editable: boolean;
  open: boolean;
  onToggle: () => void;
  onChoose: (model: string | null) => void;
}) {
  const t = useT(),
    label = entry.model ?? t("vendorDefault"),
    chipClass = `rm-pick${entry.model ? "" : " default"}`;
  return (
    <li class={`rm-row${state ? ` is-${state.phase}` : ""}`}>
      <span class="role">{entry.name}</span>
      <span class="vendor">{entry.kind}</span>
      <span class="rm-slot">
        {editable && !entry.locked_by_launch_args ? (
          <button
            type="button"
            class={chipClass}
            aria-expanded={open ? "true" : "false"}
            aria-label={t("roleModelPick", { role: entry.name, model: label })}
            disabled={state?.phase === "saving"}
            onClick={(event) => {
              event.stopPropagation();
              onToggle();
            }}
          >
            <span class="rm-name">{label}</span>
            <span class="rm-caret" aria-hidden="true">
              ▾
            </span>
          </button>
        ) : (
          <span
            class={`${chipClass} ro`}
            title={t(
              entry.locked_by_launch_args
                ? "roleModels.locked"
                : "roleModels.readOnly",
            )}
          >
            <span class="rm-name">{label}</span>
            {entry.locked_by_launch_args && (
              <span
                class="rm-lock"
                role="img"
                aria-label={t("roleModels.locked")}
              >
                🔒
              </span>
            )}
          </span>
        )}
        {open && (
          <ModelMenu entry={entry} onChoose={onChoose} onClose={onToggle} />
        )}
      </span>
      {state?.phase === "saving" && (
        <span
          class="rm-st saving"
          role="status"
          aria-label={t("roleModels.saving")}
        />
      )}
      {state?.phase === "saved" && (
        <span
          class="rm-st saved"
          role="status"
          aria-label={t("roleModels.saved")}
        >
          ✓
        </span>
      )}
      {state?.phase === "error" && (
        <div class="rm-note err" role="alert">
          {state.message}
          <button
            type="button"
            class="rm-retry"
            onClick={() => onChoose(state.wanted)}
          >
            {t("roleModels.retry")}
          </button>
        </div>
      )}
      {state?.phase === "conflict" && (
        <div class="rm-note warn" role="status">
          {t("roleModels.conflict")}
        </div>
      )}
    </li>
  );
}

/** The roles and their models at the top of the open agent dock; editable on the live board. */
export function RoleModels({
  config,
  token,
}: {
  config: BoardRoleConfig;
  token: string | null;
}) {
  const t = useT(),
    [latest, setLatest] = useState<BoardRoleConfig | null>(null),
    [rows, setRows] = useState<Record<string, RowState>>({}),
    [open, setOpen] = useState<string | null>(null),
    shown = pickShown(config, latest);
  // A newer file from the server replaces whatever this page last saved.
  // It also clears errors and conflicts, which were about the file before it.
  useEffect(() => {
    setLatest(null);
    setRows(rowsForNewFile);
  }, [config.revision]);
  useEffect(() => {
    if (!open) return;
    const close = () => setOpen(null);
    document.addEventListener("click", close);
    return () => document.removeEventListener("click", close);
  }, [open]);
  const setRow = (role: string, state: RowState) =>
    setRows((all) => ({ ...without(all, role), [role]: state }));
  const choose = async (entry: BoardRoleEntry, model: string | null) => {
    setOpen(null);
    if (!token || !shown.revision || model === entry.model) return;
    setRow(entry.name, { phase: "saving" });
    const result = await saveConfig(
      { role: entry.name },
      { model },
      shown.revision,
      token,
    );
    // Success and conflict both carry the file as it is now.
    if (result.config) setLatest(result.config);
    if (result.ok) {
      setRow(entry.name, { phase: "saved" });
      setTimeout(
        () =>
          setRows((all) =>
            all[entry.name]?.phase === "saved" ? without(all, entry.name) : all,
          ),
        SAVED_MS,
      );
    } else if (result.status === 409) {
      setRow(entry.name, { phase: "conflict" });
    } else {
      setRow(entry.name, {
        phase: "error",
        wanted: model,
        message: result.message || t("roleModels.failed"),
      });
    }
  };
  const editable = token !== null && shown.status === "ok";
  return (
    <section class="role-models" aria-labelledby="rm-title">
      <div class="rm-head">
        <h3 id="rm-title">{t("roleModels.title")}</h3>
        <span
          class="rm-info"
          role="img"
          aria-label={t("roleModels.when")}
          title={t("roleModels.when")}
        >
          ⓘ
        </span>
        {shown.path && (
          <span class="rm-file mono" title={shown.path}>
            {shown.path.split("/").pop()}
          </span>
        )}
      </div>
      {shown.status === "ok" ? (
        <ul class="rm-list">
          {shown.roles.map((entry) => (
            <Row
              key={entry.name}
              entry={entry}
              state={rows[entry.name]}
              editable={editable}
              open={open === entry.name}
              onToggle={() => setOpen(open === entry.name ? null : entry.name)}
              onChoose={(model) => void choose(entry, model)}
            />
          ))}
        </ul>
      ) : (
        <div class="muted" title={shown.error ?? undefined}>
          {t(
            shown.status === "missing"
              ? "roleModels.missing"
              : "roleModels.invalid",
          )}
        </div>
      )}
    </section>
  );
}
