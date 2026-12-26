import { MARK_PATHS } from "../../src/board/brand.js";
import { ownerName, roleHue } from "../lib/format.js";
import { useT } from "../lib/i18n.js";

const ICONS: Record<string, string> = {
  done: "M4 8.5l2.5 2.5L12 5.5",
  running: "M5.5 4.5v7l6-3.5z",
  checking: "M7 3.5a3.5 3.5 0 1 1 0 7 3.5 3.5 0 0 1 0-7zM9.6 9.6L12.5 12.5",
  "waiting-user": "M8 4v5M8 11.5v.5",
  rework: "M4.5 6A4 4 0 1 1 4 9.5M4.5 3v3h3",
  failed: "M5 5l6 6M11 5l-6 6",
  ready: "M8 4.5a3.5 3.5 0 1 1 0 7 3.5 3.5 0 0 1 0-7z",
  planned: "M8 4.5a3.5 3.5 0 1 1 0 7 3.5 3.5 0 0 1 0-7z",
  dropped: "M4.5 8h7",
  chev: "M3 5.5l5 5 5-5",
  idle: "M8 4.5a3.5 3.5 0 1 1 0 7 3.5 3.5 0 0 1 0-7z",
  command: "M3.5 5l3 3-3 3M8 11.5h4.5",
  file_change: "M4 12l.6-2.6L10.5 3.5l2 2L6.6 11.4zM9.5 4.5l2 2",
  tool: "M10.5 3.5a2.8 2.8 0 0 0-3.4 3.6L3.5 10.7l1.8 1.8 3.6-3.6a2.8 2.8 0 0 0 3.6-3.4l-1.7 1.7-1.6-.4-.4-1.6z",
  message: "M3.5 4.5h9v6h-5l-3 2.5v-2.5h-1z",
  sun: "M8 5.5a2.5 2.5 0 1 1 0 5 2.5 2.5 0 0 1 0-5zM8 1.5v1.5M8 13v1.5M1.5 8H3M13 8h1.5M3.4 3.4l1 1M11.6 11.6l1 1M3.4 12.6l1-1M11.6 4.4l1-1",
  sliders: "M2.5 5h6M11.5 5h2M10 3.5v3M2.5 11h2M7.5 11h6M6 9.5v3",
  wave: "M1.5 8c1.5-3 3-3 4.5 0s3 3 4.5 0 3-3 4.5 0",
  play: "M5 3.5v9l7.5-4.5z",
  pause: "M5.5 4v8M10.5 4v8",
  prev: "M10 3.5L5.5 8l4.5 4.5",
  next: "M6 3.5L10.5 8 6 12.5",
  ext: "M9 3.5h3.5V7M12.5 3.5L7.5 8.5M11 9.5v3H3.5V5h3",
  folder: "M2.5 4.5h4l1.5 1.5h5.5v6.5h-11z",
  warn: "M8 3l5.5 9.5h-11zM8 7v2.5M8 11v.3",
  clock: "M8 3.5a4.5 4.5 0 1 1 0 9 4.5 4.5 0 0 1 0-9zM8 5.5V8l1.8 1.2",
  inbox: "M3 9.5l1.5-5h7l1.5 5v3H3zM3 9.5h3l.7 1.3h2.6l.7-1.3h3",
  gh: "M6 12.5c-2.5.8-2.5-1.3-3.5-1.5M9.5 14v-2a1.7 1.7 0 0 0-.5-1.4c1.7-.2 3.5-.8 3.5-3.7a2.9 2.9 0 0 0-.8-2 2.7 2.7 0 0 0 0-2s-.6-.2-2.1.8a7.2 7.2 0 0 0-3.8 0C4.3 2.7 3.7 2.9 3.7 2.9a2.7 2.7 0 0 0 0 2 2.9 2.9 0 0 0-.8 2c0 2.9 1.8 3.5 3.5 3.7a1.7 1.7 0 0 0-.5 1.4v2",
};
/** What the hand-drawn look does to a shape; the filter around it sets the region. */
function RoughStroke() {
  return (
    <>
      <feTurbulence
        type="fractalNoise"
        baseFrequency="0.035"
        numOctaves="2"
        seed="4"
        result="noise"
      />
      <feDisplacementMap
        in="SourceGraphic"
        in2="noise"
        scale="3.2"
        xChannelSelector="R"
        yChannelSelector="G"
      />
    </>
  );
}
/**
 * The hand-drawn look for lines in a drawing of this size. `sk-rough` takes its region from the
 * shape's box, which has no height for a level line, so such a line would not be drawn at all.
 */
export function RoughLines({
  id,
  width,
  height,
}: {
  id: string;
  width: number;
  height: number;
}) {
  return (
    <filter
      id={id}
      filterUnits="userSpaceOnUse"
      x="0"
      y="0"
      width={width}
      height={height}
    >
      <RoughStroke />
    </filter>
  );
}
export function SvgDefs() {
  return (
    <svg width="0" height="0" style="position:absolute" aria-hidden="true">
      <defs>
        <filter id="sk-rough" x="-3%" y="-3%" width="106%" height="106%">
          <RoughStroke />
        </filter>
        <filter id="sk-rough-2" x="-3%" y="-3%" width="106%" height="106%">
          <feTurbulence
            type="fractalNoise"
            baseFrequency="0.02"
            numOctaves="2"
            seed="11"
            result="noise"
          />
          <feDisplacementMap
            in="SourceGraphic"
            in2="noise"
            scale="4"
            xChannelSelector="G"
            yChannelSelector="R"
          />
        </filter>
      </defs>
    </svg>
  );
}
/** Finished tasks of all tasks, as a solid bar. */
export function Meter({ done, total }: { done: number; total: number }) {
  return (
    <span class="kmeter">
      <i
        style={{ width: `${total ? Math.round((done / total) * 100) : 0}%` }}
      />
    </span>
  );
}
export function BrandMark() {
  return (
    <svg
      class="logo"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="1.8"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      {MARK_PATHS.map((d) => (
        <path d={d} />
      ))}
    </svg>
  );
}
export function Icon({
  name,
  label,
  size,
}: {
  name: string;
  label?: string;
  /** Needed inside SVG, where an unsized nested svg fills its viewport. */
  size?: number;
}) {
  return (
    <svg
      viewBox="0 0 16 16"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      stroke-width="1.7"
      stroke-linecap="round"
      stroke-linejoin="round"
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : "true"}
    >
      <path
        d={ICONS[name] || ICONS.idle}
        stroke-dasharray={name === "planned" ? "2 2" : undefined}
      />
    </svg>
  );
}
export function StatusToken({
  status,
  label,
}: {
  status: string;
  label: string;
}) {
  return (
    <span class={`tok s-${status}`}>
      <Icon name={status} />
      {label}
    </span>
  );
}
/** Who a task, message or agent belongs to, marked in that role's color. */
export function Who({ name, label }: { name: string; label?: string }) {
  const t = useT(),
    kind = name === "host" || name === "user" ? name : "agent";
  return (
    <span
      class={`who ${kind}`}
      style={kind === "agent" ? { "--hue": roleHue(name) } : undefined}
    >
      {label ?? ownerName(name, t)}
    </span>
  );
}
/** An icon whose text shows on hover and on keyboard focus. */
export function Info({ text }: { text: string }) {
  return (
    <button type="button" class="rm-info" aria-label={text}>
      ⓘ
      <span class="rm-tip" aria-hidden="true">
        {text}
      </span>
    </button>
  );
}
