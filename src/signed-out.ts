import "./create/create.css";
import { mountThemeToggle } from "./shared/theme";

document.getElementById("page-head")?.append(mountThemeToggle());
