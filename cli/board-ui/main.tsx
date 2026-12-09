import { render } from "preact";
import "./styles/base.css";
import "./styles/print.css";
import "./styles/tracking.css";

// Placeholder until task card 2 mounts the app.
function App() {
  return <main class="app">fenrir</main>;
}

const root = document.getElementById("app");
if (root) render(<App />, root);
