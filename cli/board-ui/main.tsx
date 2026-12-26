import { render } from "preact";
import { App } from "./App.js";
import "./styles/base.css";
import "./styles/print.css";
import "./styles/tracking.css";
import "./styles/run.css";
import "./styles/messages.css";
import "./styles/models.css";
import "./styles/signals.css";

const html = document.documentElement;
let theme: string | null = null;
try {
  theme = localStorage.getItem("fenrir-board-theme");
} catch {
  /* Storage is optional. */
}
html.setAttribute(
  "data-theme",
  theme ||
    (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light"),
);
html.setAttribute(
  "data-motion",
  matchMedia("(prefers-reduced-motion: reduce)").matches ? "still" : "live",
);
const visibility = () => html.toggleAttribute("data-hidden", document.hidden);
document.addEventListener("visibilitychange", visibility);
visibility();
const root = document.getElementById("app");
if (root) render(<App />, root);
