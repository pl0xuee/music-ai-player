import { createRoot } from "react-dom/client";

import App from "./App";
import "@fontsource-variable/inter";
import "@fontsource-variable/space-grotesk";
import "@fontsource-variable/jetbrains-mono";
import "./styles.css";
import "./polish.css";

const host = document.getElementById("root");
if (host === null) throw new Error("index.html is missing #root");

// Intentionally not wrapped in StrictMode: its double-mount would build and
// tear down an AudioContext and restart playback on every hot reload.
createRoot(host).render(<App />);
