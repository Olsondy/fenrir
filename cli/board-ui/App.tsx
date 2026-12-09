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
import { type BoardRoute, parseHash } from "./lib/router.js";
import { useBoardData } from "./lib/store.js";
import { runHeading } from "./lib/tracking.js";
import { RunView } from "./views/RunView.js";
import { SpecView, WaitingView } from "./views/SpecView.js";
import { TrackingHome } from "./views/TrackingHome.js";
export function App() {
  const [route, setRoute] = useState<BoardRoute>(() =>
      parseHash(location.hash),
    ),
    [lang, setLangState] = useState<Lang>(initialLang),
    [file, setFile] = useState<string | null>(null);
  useEffect(() => {
    const onHash = () => setRoute(parseHash(location.hash));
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
    waiting =
      overview?.runs.filter((r) => r.status === "waiting-user").length ?? 0;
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
                openFile={setFile}
                liveTick={data.liveTick}
              />
            ) : (
              <WaitingView title={t("waitingRun", { id: route.id })} />
            )
          ) : spec ? (
            <SpecView detail={spec} />
          ) : (
            <WaitingView title={t("waitingSpec", { n: route.number })} />
          )}
        </main>
      </div>
      <FileSheet
        run={route.kind === "run" ? route.id : ""}
        path={file}
        onClose={() => setFile(null)}
      />
    </I18n.Provider>
  );
}
