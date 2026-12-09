// Entra token check for the OnOtpSend callout: the only protection of a public endpoint that sends mail.
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";
import type { EmailSettings, OtpTokenVerifier } from "./ports.js";

const CLOCK_TOLERANCE_SECONDS = 30;
// Entra's callout budget is 2000 ms; jose's default JWKS fetch timeout (5000 ms) would always outlast it.
const JWKS_TIMEOUT_MS = 1500;

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\\/]/g, "\\$&");
}

/**
 * Verifies the bearer token Entra sends: signature (tenant JWKS), issuer `https://<any>.ciamlogin.com/<tenantId>/v2.0`,
 * audience = the extension app id, and `azp` (or `appid`) = Entra's authentication events service app.
 * Never throws; any failure resolves false.
 */
export function createEntraTokenVerifier(settings: EmailSettings, jwks?: JWTVerifyGetKey): OtpTokenVerifier {
  const tenant = settings.tenantId.toLowerCase();
  const issuerPattern = new RegExp(`^https://[a-z0-9-]+\\.ciamlogin\\.com/${escapeRegExp(tenant)}/v2\\.0$`);
  let getKey: JWTVerifyGetKey | undefined = jwks;
  return async (authorizationHeader) => {
    try {
      if (!authorizationHeader) return false;
      const match = /^Bearer ([^\s]+)$/.exec(authorizationHeader.trim());
      if (!match) return false;
      if (!getKey) {
        getKey = createRemoteJWKSet(new URL(`https://${tenant}.ciamlogin.com/${tenant}/discovery/v2.0/keys`), {
          timeoutDuration: JWKS_TIMEOUT_MS,
        });
      }
      const { payload } = await jwtVerify(match[1], getKey, {
        audience: settings.extensionAppId,
        clockTolerance: CLOCK_TOLERANCE_SECONDS,
        algorithms: ["RS256"],
        requiredClaims: ["exp"],
      });
      if (typeof payload.iss !== "string" || !issuerPattern.test(payload.iss)) return false;
      const caller = "azp" in payload ? payload.azp : payload.appid;
      return typeof caller === "string" && caller === settings.callerAppId;
    } catch {
      return false;
    }
  };
}
