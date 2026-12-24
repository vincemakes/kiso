import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.js";
import "./styles/tokens.css";
import "./styles/base.css";
import "./styles/stream.css";
import "./styles/pagecard.css";
import "./styles/composer.css";
import "./styles/sidebar.css";
import "./styles/settings.css";
import "./styles/rail.css";
import "./styles/panels.css";
import "./styles/workbench.css";
import "./styles/phone.css";
import "./styles/app.css";
import { watchPages } from "./state/siteview.js";
import { fitPhone } from "./state/viewport.js";

fitPhone();
watchPages();
createRoot(document.getElementById("root")!).render(
	<StrictMode>
		<App />
	</StrictMode>,
);
