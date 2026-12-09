import "./create/create.css";
import { accountHelp } from "./account-help";

// The public page signed-out visitors land on (the hosted 401 override points here). The HTML already carries the
// same words and links; this swaps in the shared version so the wording lives in one place.
const HREF = "/.auth/login/familyid?post_login_redirect_uri=/create.html";
document.getElementById("account-help")?.replaceChildren(accountHelp(HREF));
