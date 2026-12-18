import ReactDOM from "react-dom/client";
import App from "./App";

// Apply mini-window class before first render to avoid initial opaque flash.
if (window.location.pathname === "/mini") {
  document.documentElement.classList.add("mini-window");
  document.body.classList.add("mini-window");
}

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <App />,
);
