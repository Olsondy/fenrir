import type { ComponentChildren } from "preact";
import { useContext, useEffect, useRef, useState } from "preact/hooks";
import { BOARD_STRINGS } from "../../src/board/strings.js";
import { stamp } from "../lib/format.js";
import { I18n, type Lang, useT } from "../lib/i18n.js";
import { BrandMark, Icon } from "./common.js";

const HOME_HASH = "#";
export function TopBar({
  project,
  repo,
  crumb,
  waiting,
  online,
  snapshotAt,
}: {
  project: string;
  repo: string | null;
  crumb?: string;
  waiting: number;
  online: boolean;
  /** Set on a static export: when its data was read. */
  snapshotAt?: string;
}) {
  const t = useT(),
    valid = repo && /^[\w.-]+\/[\w.-]+$/.test(repo),
    label = t(valid ? "projectRepo" : "projectDir", {
      name: valid ? repo : project,
    });
  return (
    <nav class="gbar" aria-label={t("tracking")}>
      <span class="gbrand">
        <BrandMark />
        <b>fenrir</b>
        <span class="project">
          {valid ? (
            <a
              href={`${"https:" + "//github.com/"}${repo}`}
              target="_blank"
              rel="noopener noreferrer"
              title={label}
              aria-label={label}
            >
              <Icon name="gh" />
              <span>{repo}</span>
            </a>
          ) : (
            <span title={label}>
              <Icon name="folder" />
              <span>{project}</span>
            </span>
          )}
        </span>
      </span>
      <a class={`gcrumb${crumb ? "" : " here"}`} href={HOME_HASH}>
        {t("tracking")}
      </a>
      {crumb && (
        <>
          <span class="gsep">›</span>
          <span class="gcur">{crumb}</span>
        </>
      )}
      <span class="gfill" />
      {crumb && waiting > 0 && (
        <a class="gwait" href={HOME_HASH}>
          {t("waitButton", { n: waiting })}
        </a>
      )}
      {snapshotAt ? (
        <span class="gconn" title={snapshotAt}>
          <span class="pulse off" />
          {t("snapshotAt", { time: stamp(snapshotAt) })}
        </span>
      ) : (
        <span class="gconn">
          <span class={`pulse${online ? "" : " off"}`} />
          {t(online ? "live" : "reconnecting")}
        </span>
      )}
    </nav>
  );
}
export function Tools({ lead }: { lead?: ComponentChildren }) {
  const { lang, t, setLang } = useContext(I18n);
  const [motion, setMotion] = useState(() =>
    typeof document !== "undefined"
      ? document.documentElement.getAttribute("data-motion") !== "still"
      : true,
  );
  const [dark, setDark] = useState(
    () =>
      typeof document !== "undefined" &&
      document.documentElement.getAttribute("data-theme") === "dark",
  );
  useEffect(() => {
    document.documentElement.lang = t("langTag");
    document.title = t("title");
  }, [t]);
  return (
    <div class="tools">
      {lead}
      <button
        type="button"
        class="tool"
        aria-pressed={motion}
        title={t("motionTitle")}
        onClick={() => {
          document.documentElement.setAttribute(
            "data-motion",
            motion ? "still" : "live",
          );
          setMotion(!motion);
        }}
      >
        <Icon name="wave" />
        {t(motion ? "motionLive" : "motionStill")}
      </button>
      <button
        type="button"
        class="tool"
        title={t("themeTitle")}
        onClick={() => {
          const value = dark ? "light" : "dark";
          document.documentElement.setAttribute("data-theme", value);
          try {
            localStorage.setItem("fenrir-board-theme", value);
          } catch {
            /* Storage is optional. */
          }
          setDark(!dark);
        }}
      >
        <Icon name="sun" />
        {t(dark ? "dark" : "light")}
      </button>
      <select
        class="lang"
        aria-label={t("language")}
        value={lang}
        onChange={(e) => setLang(e.currentTarget.value as Lang)}
      >
        {(Object.keys(BOARD_STRINGS) as Lang[]).map((k) => (
          <option value={k}>{BOARD_STRINGS[k].langName}</option>
        ))}
      </select>
    </div>
  );
}
export function FileSheet({
  run,
  path,
  onClose,
}: {
  run: string;
  path: string | null;
  onClose: () => void;
}) {
  const t = useT(),
    dialog = useRef<HTMLDivElement>(null),
    [body, setBody] = useState(""),
    [note, setNote] = useState<string | null>(null);
  useEffect(() => {
    if (path === null) return;
    dialog.current?.focus();
    let active = true;
    setBody(t("loading"));
    setNote(null);
    fetch(
      `/api/runs/${encodeURIComponent(run)}/file?path=${encodeURIComponent(path)}`,
    )
      .then(async (r) => {
        const data = (await r.json()) as {
          error?: string;
          content: string;
          truncated?: boolean;
          size: number;
        };
        if (active) {
          setBody(r.ok ? data.content : data.error || t("fileError"));
          setNote(
            r.ok && data.truncated
              ? t("fileTruncated", { n: data.content.length, size: data.size })
              : null,
          );
        }
      })
      .catch((err: unknown) => {
        if (active)
          setBody(
            t("fileErrorWith", {
              msg: err instanceof Error ? err.message : String(err),
            }),
          );
      });
    return () => {
      active = false;
    };
  }, [run, path, t]);
  if (path === null) return null;
  return (
    <div
      class="sheet-wrap open"
      role="dialog"
      aria-modal="true"
      aria-label={t("file")}
      tabIndex={-1}
      ref={dialog}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") onClose();
      }}
    >
      <div class="sheet">
        <div class="side-head">
          <h2 class="mono" style="font-size:13px">
            {path}
          </h2>
          <button
            type="button"
            class="x"
            aria-label={t("closeFile")}
            onClick={onClose}
          >
            ×
          </button>
        </div>
        <pre>{body}</pre>
        {note && <div class="note">{note}</div>}
      </div>
    </div>
  );
}
