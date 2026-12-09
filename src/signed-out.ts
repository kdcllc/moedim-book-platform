import "./create/create.css";
import { providerSignOutUrl } from "./create/account";

// The site's session is already gone (/.auth/logout sent us here). Once per visit, also end the sign-in provider's
// session, so the next sign-in asks for an email code again. A tab-scoped flag stops a loop when it sends us back.
const FLAG = "signed-out:provider";
const endpoint = document.querySelector<HTMLMetaElement>('meta[name="familyid-logout"]')?.content;
const target = providerSignOutUrl(endpoint, location.origin);

let go = false;
try {
  if (target && !sessionStorage.getItem(FLAG)) {
    sessionStorage.setItem(FLAG, "1");
    go = true;
  } else {
    sessionStorage.removeItem(FLAG);
  }
} catch {
  // storage blocked: stay here rather than risk a loop
}
if (go && target) location.replace(target);
