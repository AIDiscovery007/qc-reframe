import type { ComponentProps } from "react";
import ReactDOM from "react-dom/client";
import App from "../popup/App";
import { GenerationEffectContext } from "../popup/GenerationPanel";
import GenerationEffect from "./GenerationEffect";
import LoadingEffect from "./LoadingEffect";
import { LoadingEffectContext } from "../popup/LoadingPlaceholder";
import "@fontsource-variable/inter/wght.css";
import "../popup/style.css";
import "./styles.css";
import "../popup/coss.css";

document.documentElement.classList.add("workspace-page");
const renderGenerationEffect = (props: ComponentProps<typeof GenerationEffect>) => <GenerationEffect {...props} />;
const renderLoadingEffect = () => <LoadingEffect />;
ReactDOM.createRoot(document.getElementById("root")!).render(<GenerationEffectContext value={renderGenerationEffect}><LoadingEffectContext value={renderLoadingEffect}><App /></LoadingEffectContext></GenerationEffectContext>);
