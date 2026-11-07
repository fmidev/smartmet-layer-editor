import { createRoot } from "react-dom/client";
import { App } from "./App";
import { initToken } from "./api";
import "./styles.css";

try { initToken(window.location, sessionStorage); } catch { /* storage unavailable: calls will 401 with guidance */ }
createRoot(document.getElementById("root")!).render(<App />);
