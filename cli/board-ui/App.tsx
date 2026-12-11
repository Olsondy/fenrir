import { useEffect, useMemo, useState } from "preact/hooks";
import { FileSheet, TopBar } from "./components/chrome.js";
import { SvgDefs } from "./components/common.js";
import {
  I18n,
  initialLang,
  type Lang,
  storeLang,
  translator,
} from "./lib/i18n.js";
import { frameLoader } from "./lib/replay.js";
import { type BoardRoute, parseHash } from "./lib/router.js";
import { readSnapshot, useBoardData } from "./lib/store.js";
import { runHeading } from "./lib/tracking.js";
import { RunView } from "./views/RunView.js";
import { SpecView, WaitingView } from "./views/SpecView.js";
import { TrackingHome } from "./views/TrackingHome.js";

/** The page to open: the URL's hash, else the page a static export was asked to open on. */
function initialRoute(hash: string): BoardRoute {
  const start = hash ? undefined : readSnapshot()?.start;
  return start ?? parseHash(hash);
}
export function App() {
  const [route, setRoute] = useState<BoardRoute>(() =>
      initialRoute(location.hash),
    ),
    [lang, setLangState] = useState<Lang>(initialLang),
    [file, setFile] = useState<{ run: string; path: string } | null>(null);
  useEffect(() => {
    const onHash = () => {
      setFile(null);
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
  const heading =
    route.kind === "run" && overview && run
      ? runHeading(overview, route.id, run.summary.title)
      : null;
  const crumb =
    route.kind === "run"
      ? heading
        ? `${heading.numbers.length ? `${heading.numbers.map((n) => `#${n}`).join(" · ")} ` : ""}${heading.title}`
        : route.id
      : route.kind === "spec"
        ? spec
          ? `#${spec.spec.number} ${spec.spec.title}`
          : `#${route.number}`
        : undefined;
  return (
    <I18n.Provider value={{ lang, t, setLang }}>
      <SvgDefs />
      <div class="app">
        <TopBar
          project={overview?.project ?? "fenrir"}
          repo={overview?.tracker.repo ?? null}
          {...(crumb ? { crumb } : {})}
          waiting={waiting}
          online={data.online}
          {...(data.isSnapshot && overview
            ? { snapshotAt: overview.generated_at }
            : {})}
        />
        <main class="main">
          {route.kind === "home" ? (
            overview ? (
              <TrackingHome overview={overview} />
            ) : (
              <WaitingView title={t("loading")} />
            )
          ) : route.kind === "run" ? (
            run && overview ? (
              <RunView
                key={run.summary.id}
                detail={run}
                overview={overview}
                openFile={
                  data.isSnapshot
                    ? null
                    : (path) => setFile({ run: run.summary.id, path })
                }
                loadFrame={frameLoader(
                  run.summary.id,
                  data.isSnapshot ? data.replays : null,
                )}
                liveTick={data.liveTick}
              />
            ) : (
              <WaitingView title={t("waitingRun", { id: route.id })} />
            )
          ) : spec ? (
            <SpecView key={spec.spec.number} detail={spec} />
          ) : (
            <WaitingView title={t("waitingSpec", { n: route.number })} />
          )}
        </main>
      </div>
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
