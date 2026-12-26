import { useEffect, useRef, useState } from "preact/hooks";
import type { BoardRoleConfig } from "../../src/board/types.js";
import type { SettingKey, SettingsChange } from "../../src/config/settings.js";
import { useT } from "../lib/i18n.js";
import {
  type ConfigChange,
  pickShown,
  type RowState,
  readWriteToken,
  revisionChain,
  rowsForNewFile,
  type SaveTarget,
  saveConfig,
} from "../lib/role-models.js";
import { Configuration } from "./Configuration.js";
import { Icon, Info } from "./common.js";
import { RoleModels } from "./RoleModels.js";

/** Read once: the live server embeds it; a static snapshot has none and stays read-only. */
const writeToken =
  typeof document === "undefined" ? null : readWriteToken(document);

/** How long the saved check stays on a row. */
const SAVED_MS = 2000;

/** Row states by what they belong to: a role may be named like the host or a setting. */
interface Rows {
  host: Record<string, RowState<ConfigChange>>;
  roles: Record<string, RowState<ConfigChange>>;
  settings: Record<string, RowState<SettingsChange>>;
}
const HOST = "host";

type Tab = "models" | "config";
const TABS: readonly Tab[] = ["models", "config"];

/** Opens the panel; goes first in the header tools. */
export function SettingsButton({ onOpen }: { onOpen: () => void }) {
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
      {t("settings.title")}
    </button>
  );
}

/**
 * The panel with the models and the rest of the configuration; editable on the
 * live board. A static export carries no configuration beyond the models and
 * shows those alone. The panel stays mounted while closed, so that a save that
 * fails after closing is still shown when it opens again.
 */
export function Settings({
  config,
  open,
  onClose,
}: {
  config: BoardRoleConfig;
  open: boolean;
  onClose: () => void;
}) {
  const t = useT(),
    [latest, setLatest] = useState<BoardRoleConfig | null>(null),
    [rows, setRows] = useState<Rows>({ host: {}, roles: {}, settings: {} }),
    [menu, setMenu] = useState<string | null>(null),
    [tab, setTab] = useState<Tab>("models"),
    dialog = useRef<HTMLDivElement>(null),
    queue = useRef<Promise<void>>(Promise.resolve()),
    [revisions] = useState(revisionChain),
    shown = pickShown(config, latest);
  // A newer file from the server replaces whatever this page last saved.
  // It also clears errors and conflicts, which were about the file before it.
  useEffect(() => {
    setLatest(null);
    setRows((all) => ({
      host: rowsForNewFile(all.host),
      roles: rowsForNewFile(all.roles),
      settings: rowsForNewFile(all.settings),
    }));
  }, [config.revision]);
  useEffect(() => {
    if (menu === null) return;
    const close = () => setMenu(null);
    document.addEventListener("click", close);
    return () => document.removeEventListener("click", close);
  }, [menu]);
  useEffect(() => {
    if (!open) return;
    const opener = document.activeElement;
    dialog.current?.focus();
    return () => {
      setMenu(null);
      // The next opening starts at the models. Set here, not on opening, where it
      // could undo a quick click on the other tab.
      setTab("models");
      if (opener instanceof HTMLElement) opener.focus();
    };
  }, [open]);
  if (!open) return null;

  function save<G extends keyof Rows>(
    group: G,
    key: string,
    target: SaveTarget,
    change: G extends "settings" ? SettingsChange : ConfigChange,
  ) {
    const seen = shown.revision,
      token = writeToken;
    if (!token || !seen || rows[group][key]?.phase === "saving") return;
    const setRow = (state: RowState<typeof change>) =>
      setRows((all) => ({ ...all, [group]: { ...all[group], [key]: state } }));
    setRow({ phase: "saving" });
    // One at a time: each save changes the revision that the next one must name.
    queue.current = queue.current.then(async () => {
      const revision = revisions.current(seen),
        result = await saveConfig(target, change, revision, token);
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
        const saved = { phase: "saved" } as const;
        setRow(saved);
        setTimeout(
          () =>
            setRows((all) => {
              if (all[group][key] !== saved) return all;
              const { [key]: _, ...rest } = all[group];
              return { ...all, [group]: rest };
            }),
          SAVED_MS,
        );
      } else if (result.status === 409) {
        setRow({ phase: "conflict" });
      } else {
        setRow({
          phase: "error",
          wanted: change,
          message: result.message,
        });
      }
    });
  }
  const { settings } = shown;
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
          <h2 id="rm-title">{t("settings.title")}</h2>
          <Info
            text={t(settings ? "settings.scope" : "roleModels.scope", {
              file: shown.path ?? ".fenrir/config.yaml",
            })}
          />
          <button
            type="button"
            class="x"
            aria-label={t("settings.close")}
            onClick={onClose}
          >
            ×
          </button>
        </div>
        {shown.status !== "ok" ? (
          <div class="rm-empty">
            <p>
              {t(
                shown.status === "missing"
                  ? "roleModels.missing"
                  : "roleModels.invalid",
              )}
            </p>
            {shown.error && <p class="rm-note err mono">{shown.error}</p>}
          </div>
        ) : (
          <>
            {settings && (
              <div class="st-tabs" role="tablist">
                {TABS.map((name) => (
                  <button
                    key={name}
                    type="button"
                    role="tab"
                    id={`st-tab-${name}`}
                    aria-selected={tab === name}
                    aria-controls="st-panel"
                    tabIndex={tab === name ? 0 : -1}
                    onClick={() => setTab(name)}
                    onKeyDown={(event) => {
                      if (!["ArrowLeft", "ArrowRight"].includes(event.key))
                        return;
                      const other = name === "models" ? "config" : "models";
                      setTab(other);
                      document.getElementById(`st-tab-${other}`)?.focus();
                    }}
                  >
                    {t(`settings.tab.${name}`)}
                  </button>
                ))}
              </div>
            )}
            <div
              id="st-panel"
              {...(settings
                ? { role: "tabpanel", "aria-labelledby": `st-tab-${tab}` }
                : {})}
            >
              {settings && tab === "config" ? (
                <Configuration
                  settings={settings}
                  rows={rows.settings}
                  onSave={(setting: SettingKey, change) =>
                    save("settings", setting, "settings", change)
                  }
                />
              ) : (
                <RoleModels
                  config={shown}
                  host={rows.host[HOST]}
                  roles={rows.roles}
                  editable={writeToken !== null}
                  menu={menu}
                  setMenu={setMenu}
                  onSave={(target, change) =>
                    target === "host"
                      ? save("host", HOST, target, change)
                      : save("roles", target.role, target, change)
                  }
                />
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
