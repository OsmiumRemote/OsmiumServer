import worker, { OsmiumSignalingHub, sendCommunityOfflineNotice, sendLayoutShareEmail } from "./core.mjs";
import { CommunityRelay, isPublicIPv4 } from "./community-relay.mjs";
import { RelayGeoIndex } from "./relay-geo.mjs";
import { RelayNodeLifecycle } from "./relay-node-lifecycle.mjs";
import { RelaySessionStats } from "./relay-observation.mjs";
import { RelayAccountLimits } from "./relay-account-limits.mjs";
import { RelayRoutingHealth } from "./relay-routing-health.mjs";
import { createMessageCenter, messageReadBodyLimit, messageReadPath } from "./message-center.mjs";
import { openContributorPortal } from "./contributor.mjs";
import { openLayoutExchange, submissionBodyLimit } from "./layout-exchange/store.mjs";
import { openLayoutReview } from "./layout-exchange/review.mjs";
import { isReleasePath, openReleasePortal } from "./release/portal.mjs";
import { deviceAnnotationsBodyLimit, deviceAnnotationsPath } from "./device-annotations.mjs";
import { TOUCH_LAYOUTS_MAX_BYTES } from "./touch-layouts.mjs";

export const contract = 1;
export { OsmiumSignalingHub as Hub };

function viewOf(state, env) {
  const methods = OsmiumSignalingHub.prototype;
  return new Proxy(state, {
    get(target, key, receiver) {
      if (key === "env") return env;
      if (Object.hasOwn(target, key)) return target[key];
      return Reflect.get(methods, key, receiver);
    }
  });
}

export function createBusiness(shared, pin) {
  const { db, settings, signaling, relay, portals, access } = shared;
  const env = Object.create(settings);
  const hub = viewOf(signaling, env);
  env.PIN_SESSION = pin;
  env.SIGNALING_HUB = { idFromName: name => String(name || "global"), get: () => hub };
  env.BROADCAST_MESSAGE_CENTER = () => hub.broadcastMessageCenterChanged();
  env.MESSAGE_CENTER = createMessageCenter(db);
  const secret = env.APP_SECRET?.trim() ?? "";
  const exchange = secret.length >= 32 ? openLayoutExchange(db, env.ACCOUNT_STORAGE, secret,
    (uid, address) => sendLayoutShareEmail(env, uid, address), portals.layouts, env.IMAGE_REVIEWS) : null;
  env.LAYOUT_EXCHANGE = exchange;
  let mounted = false;
  let updates;
  Object.defineProperty(env, "RELEASE_UPDATES", {
    get: () => mounted ? settings.RELEASE_UPDATES : updates,
    set: value => {
      if (mounted) settings.RELEASE_UPDATES = value;
      else updates = value;
    }
  });
  const release = env.OSMIUM_RELEASE_ENABLED === "true"
    ? openReleasePortal(db, env, { ...access.release, runtime: portals.release }) : null;
  const review = env.OSMIUM_LAYOUT_REVIEW_ORIGIN
    ? openLayoutReview(db, env, exchange, { ...access.review, runtime: portals.review }) : null;
  const contributor = openContributorPortal(relay, env, access.peerIp, { runtime: portals.contributor });

  function activate() {
    hub.configureRouting(env);
    mounted = true;
    release?.refresh();
    Object.setPrototypeOf(relay, CommunityRelay.prototype);
    Object.setPrototypeOf(relay.accountLimits, RelayAccountLimits.prototype);
    Object.setPrototypeOf(relay.lifecycle, RelayNodeLifecycle.prototype);
    if (relay.sessionStats) Object.setPrototypeOf(relay.sessionStats, RelaySessionStats.prototype);
    else relay.sessionStats = new RelaySessionStats(db, relay.maskKey, relay.clock);
    for (const state of relay.routingHealthStates()) Object.setPrototypeOf(state, RelayRoutingHealth.prototype);
    if (relay.geoIndex) {
      Object.setPrototypeOf(relay.geoIndex, RelayGeoIndex.prototype);
      relay.geoIndex.isPublic = isPublicIPv4;
      relay.geoIndex.configure(JSON.parse(env.RELAY_GEO_WEIGHTS_JSON || "{}"));
    }
    relay.sendOfflineNotice = (address, name, since) => sendCommunityOfflineNotice(env, address, name, since);
  }

  function bodyLimit(path) {
    if (path === "/api/internal/feedback/log") return 4_001_024;
    if (path === "/api/internal/feedback/image") return 6_668_000;
    if (path === messageReadPath) return messageReadBodyLimit;
    if (path === "/api/account/layout-exchange/submit") return submissionBodyLimit;
    if (path === deviceAnnotationsPath) return deviceAnnotationsBodyLimit;
    if (path === "/api/account/touch-layouts") return TOUCH_LAYOUTS_MAX_BYTES;
    if (path === "/api/account/profile") return 98304;
    if (path === "/api/account/quick-launch/apps") return 163840;
    if (path === "/api/account/shell-credentials") return 22500;
    if (path === "/api/account/layout-exchange/import" || path === "/api/account/layout-exchange/delete" ||
        path === "/api/account/layout-exchange/engagement" || path === "/api/account/devices/update" ||
        path === "/api/account/devices/update/check") return 512;
    return 16384;
  }

  return {
    hub, release, review, contributor, exchange, activate, bodyLimit, isReleasePath,
    fetch: (request, context) => worker.fetch(request, env, context),
    refresh: () => { hub.configureRouting(env); release?.refresh(); }
  };
}
