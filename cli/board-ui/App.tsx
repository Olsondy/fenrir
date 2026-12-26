import { useEffect, useMemo, useState } from "preact/hooks";
import { FileSheet, TopBar } from "./components/chrome.js";
import { SvgDefs } from "./components/common.js";
import { Settings } from "./components/Settings.js";
import {
  I18n,
  initialLang,
  type Lang,
  storeLang,
  translator,
} from "./lib/i18n.js";
import { frameLoader } from "./lib/replay.js";
import { type BoardRoute, initialRoute, parseHash } from "./lib/router.js";
import { readSnapshot, useBoardData } from "./lib/store.js";
import { messageLoader } from "./lib/talk.js";
import { RunView } from "./views/RunView.js";
import { SpecView, WaitingView } from "./views/SpecView.js";
import { TrackingHome } from "./views/TrackingHome.js";

export function App() {
  const [route, setRoute] = useState<BoardRoute>(() =>
      initialRoute(location.href, readSnapshot()?.start),
    ),
    [lang, setLangState] = useState<Lang>(initialLang),
    [file, setFile] = useState<{ run: string; path: string } | null>(null),
    [settings, setSettings] = useState(false),
    openSettings = () => setSettings(true);
  useEffect(() => {
    const onHash = () => {
      setFile(null);
      setSettings(false);
      setRoute(parseHash(location.hash));
    };
    addEventListener("hashchange", onHash);
    return () => removeEventListener("hashchange", onHash);
  }, []);
  const data = useBoardData(route),
    t = useMemo(() => translator(lang), [lang]),
    setLang = (value: Lang) => {
      setLangState(value);
      storeLang(value);
    };
  const overview = data.overview,
    run = data.runDetail,
    spec = data.specDetail,
    waiting = overview?.tracking.counts.waiting ?? 0;
  return (
    <I18n.Provider value={{ lang, t, setLang }}>
      <SvgDefs />
      <div class="app">
        <TopBar
          project={overview?.project ?? "fenrir"}
          repo={overview?.tracker.repo ?? null}
          home={route.kind === "home"}
          waiting={waiting}
          online={data.online}
          {...(data.isSnapshot && overview
            ? { snapshotAt: overview.generated_at }
            : {})}
        />
        <main class="main">
          {route.kind === "home" ? (
            overview ? (
              <TrackingHome overview={overview} openSettings={openSettings} />
            ) : (
              <WaitingView title={t("loading")} />
            )
          ) : route.kind === "run" ? (
            run && overview ? (
              <RunView
                key={run.summary.id}
                detail={run}
                overview={overview}
                openSettings={openSettings}
                openFile={
                  data.isSnapshot
                    ? null
                    : (path) => setFile({ run: run.summary.id, path })
                }
                loadFrame={frameLoader(
                  run.summary.id,
                  data.isSnapshot ? data.replays : null,
                )}
                loadMessage={
                  data.isSnapshot ? null : messageLoader(run.summary.id)
                }
                liveTick={data.liveTick}
                task={route.task}
              />
            ) : (
              <WaitingView title={t("waitingRun", { id: route.id })} />
            )
          ) : spec ? (
            <SpecView
              key={spec.spec.number}
              detail={spec}
              repo={overview?.tracker.repo ?? null}
              task={route.task}
            />
          ) : (
            <WaitingView title={t("waitingSpec", { n: route.number })} />
          )}
        </main>
      </div>
      {overview && (
        <Settings
          config={overview.roles_config}
          open={settings}
          onClose={() => setSettings(false)}
        />
      )}
      {!data.isSnapshot && (
        <FileSheet
          run={route.kind === "run" ? route.id : ""}
          path={
            route.kind === "run" && file?.run === route.id ? file.path : null
          }
          onClose={() => setFile(null)}
        />
      )}
    </I18n.Provider>
  );
}
