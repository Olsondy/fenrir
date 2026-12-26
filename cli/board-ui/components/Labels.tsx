import { useLayoutEffect, useRef, useState } from "preact/hooks";
import type { IssueLabel } from "../../src/board/types.js";
import { useT } from "../lib/i18n.js";
import { fitLabels } from "../lib/tracking.js";

/** Left and right border of a label, which `scrollWidth` leaves out. */
const borders = 3;
/** An issue's labels in one line, in GitHub's colors; those that do not fit are counted. */
export function Labels({ labels }: { labels: IssueLabel[] }) {
  const t = useT(),
    row = useRef<HTMLSpanElement>(null),
    [shown, setShown] = useState(labels.length),
    names = labels.map((label) => label.name).join(t("listSep"));
  useLayoutEffect(() => {
    const element = row.current;
    if (!element) return;
    const measure = () =>
      setShown(
        fitLabels(
          [...element.querySelectorAll<HTMLElement>(".klabel")].map(
            // Its natural width, also while it is cut off.
            (label) => Math.max(label.offsetWidth, label.scrollWidth + borders),
          ),
          element.clientWidth,
        ),
      );
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [names]);
  if (!labels.length) return null;
  return (
    <span
      class="klabels"
      ref={row}
      role="img"
      aria-label={t("labelsAria", { list: names })}
      title={names}
    >
      {labels.map((label, i) => (
        <span
          key={label.name}
          class={`klabel${i < shown ? "" : " over"}`}
          style={label.color ? { "--label": `#${label.color}` } : undefined}
        >
          {label.name}
        </span>
      ))}
      {shown < labels.length && (
        <span class="kmorelabels">+{labels.length - shown}</span>
      )}
    </span>
  );
}
