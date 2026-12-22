"use strict";

const API = "https://api-inmobile-uk.easypack24.net";
const ACCOUNT = "https://account.inpost-group.com";
const DASHBOARD = "https://myaccount.inpost-group.com";
const CLIENT_ID = "inpost-uk-mobile";
const REDIRECT_URI = "https://account.inpost-group.com/callback";
const LOGIN_TIMEOUT_MS = 15 * 60 * 1000;
const EXPIRY_MARGIN_MS = 60 * 1000;

class LoginRequired extends Error {}

function base64Url(bytes) {
  return btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
}

function randomToken() {
  return base64Url(crypto.getRandomValues(new Uint8Array(32)));
}

async function sha256Base64Url(text) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return base64Url(new Uint8Array(digest));
}

// The event page can stop while the user logs in, so the pending login lives in storage.
async function startLogin(originTab) {
  const verifier = randomToken();
  const state = randomToken();
  const url = new URL(`${ACCOUNT}/oauth2/authorize`);
  url.search = new URLSearchParams({
    response_type: "code",
    client_id: CLIENT_ID,
    redirect_uri: REDIRECT_URI,
    scope: "openid",
    code_challenge: await sha256Base64Url(verifier),
    code_challenge_method: "S256",
    state,
    nonce: randomToken(),
    response_mode: "query",
    lang: "en-GB",
    supported_markets: "GB",
  });
  const tab = await browser.tabs.create({ url: "about:blank", windowId: originTab.windowId });
  await browser.storage.local.set({
    pendingLogin: { verifier, state, originTabId: originTab.id, loginTabId: tab.id, startedAt: Date.now() },
  });
  await browser.tabs.update(tab.id, { url: url.href });
}

async function reportLogin(originTabId, error) {
  await browser.tabs.update(originTabId, { active: true }).catch(() => {});
  await browser.tabs.sendMessage(originTabId, { type: "login-finished", error }).catch(() => {});
}

async function requestTokens(fields) {
  const response = await fetch(`${API}/global/oauth2/token`, {
    method: "POST",
    credentials: "omit",
    body: new URLSearchParams({ client_id: CLIENT_ID, ...fields }),
  });
  if (response.status === 400 || response.status === 401) {
    throw new LoginRequired();
  }
  if (!response.ok) {
    throw new Error(`InPost login server error (${response.status}).`);
  }
  const data = await response.json();
  const tokens = {
    access: data.access_token,
    refresh: data.refresh_token,
    expiresAt: Date.now() + data.expires_in * 1000,
  };
  await browser.storage.local.set({ tokens });
  return tokens;
}

// Google returns to the root address of the login site, which redirects to a merchant login.
// That login replaces the pending one in the same session, so the popup must skip the root address.
// The login page reads the Google result from the URL fragment.
// Firefox match patterns include the fragment, so the listener pattern needs "#*".
async function keepLoginAfterGoogle(details) {
  const { pendingLogin } = await browser.storage.local.get("pendingLogin");
  if (!pendingLogin || Date.now() - pendingLogin.startedAt > LOGIN_TIMEOUT_MS) {
    return {};
  }
  const url = new URL(`${ACCOUNT}/auth`);
  url.search = new URLSearchParams({ lang: "en-GB", client_id: CLIENT_ID });
  url.hash = new URL(details.url).hash;
  return { redirectUrl: url.href };
}

async function finishLogin(details) {
  const { pendingLogin } = await browser.storage.local.get("pendingLogin");
  const params = new URL(details.url).searchParams;
  if (!pendingLogin || params.get("state") !== pendingLogin.state) {
    return;
  }
  await browser.storage.local.remove("pendingLogin");

  let error = null;
  try {
    if (Date.now() - pendingLogin.startedAt > LOGIN_TIMEOUT_MS || !params.get("code")) {
      throw new Error("The InPost login did not finish. Try again.");
    }
    await requestTokens({
      grant_type: "authorization_code",
      redirect_uri: REDIRECT_URI,
      code_verifier: pendingLogin.verifier,
      code: params.get("code"),
    });
  } catch (e) {
    error = e instanceof LoginRequired ? "InPost did not accept the login. Try again." : e.message;
  }

  await reportLogin(pendingLogin.originTabId, error);
  await browser.tabs.remove(details.tabId).catch(() => {});
}

async function reportDashboard(details) {
  const { pendingLogin } = await browser.storage.local.get("pendingLogin");
  if (!pendingLogin || details.tabId !== pendingLogin.loginTabId) {
    return;
  }
  await browser.storage.local.remove("pendingLogin");
  await reportLogin(
    pendingLogin.originTabId,
    "InPost opened its account page and did not return to the tracking page. Try again."
  );
}

// One shared refresh: InPost can reject a refresh token that is used twice.
let refreshInProgress = null;

function refreshTokens(refreshToken) {
  refreshInProgress ??= requestTokens({
    grant_type: "refresh_token",
    refresh_token: refreshToken,
  }).finally(() => {
    refreshInProgress = null;
  });
  return refreshInProgress;
}

async function accessToken(forceRefresh) {
  const { tokens } = await browser.storage.local.get("tokens");
  if (!tokens) {
    throw new LoginRequired();
  }
  if (!forceRefresh && Date.now() < tokens.expiresAt - EXPIRY_MARGIN_MS) {
    return tokens.access;
  }
  return (await refreshTokens(tokens.refresh)).access;
}

// The InPost app sends a device ID with each request. This random ID belongs to the plugin only.
async function deviceId() {
  const stored = await browser.storage.local.get("deviceId");
  if (stored.deviceId) {
    return stored.deviceId;
  }
  const id = crypto.randomUUID();
  await browser.storage.local.set({ deviceId: id });
  return id;
}

async function callApi(path, { headers = {}, ...options } = {}) {
  const send = async (forceRefresh) =>
    fetch(API + path, {
      ...options,
      credentials: "omit",
      headers: {
        "X-App-Id": "uk.co.inpost.inmobile",
        "X-OriginApp": "UK",
        "device-uid": await deviceId(),
        ...headers,
        Authorization: `Bearer ${await accessToken(forceRefresh)}`,
      },
    });
  const response = await send(false);
  if (response.status !== 401) {
    return response;
  }
  const retry = await send(true);
  if (retry.status === 401) {
    throw new Error("You are logged in, but InPost refused the photo request (error 401).");
  }
  return retry;
}

function callPhoto(path) {
  return callApi(path, { headers: { Accept: "image/png, image/jpeg" } });
}

// The InPost page policy allows data: images and blocks blob: images.
async function photoResult(response) {
  const blob = await response.blob();
  if (!/^image\/(png|jpeg)\b/.test(blob.type)) {
    throw new Error("InPost sent a reply that is not a photo.");
  }
  const dataUrl = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
  return { status: "photo", dataUrl };
}

function isMissing(response) {
  return response.status === 403 || response.status === 404;
}

function assertOk(response, action) {
  if (!response.ok) {
    throw new Error(`InPost could not ${action} (error ${response.status}).`);
  }
}

const PARCEL_HEADERS = { "x-inpost-yodel-parcels-enabled": "true" };

async function findParcelId(parcel) {
  const response = await callApi(`/v4/parcels/tracked/${parcel}`, { headers: PARCEL_HEADERS });
  if (isMissing(response)) {
    return null;
  }
  assertOk(response, "look up the parcel");
  return (await response.json()).parcelId ?? null;
}

async function addParcel(parcel) {
  const response = await callApi("/v4/parcels/observed", {
    method: "POST",
    headers: { ...PARCEL_HEADERS, "Content-Type": "application/json" },
    body: JSON.stringify({ shipmentNumber: parcel }),
  });
  assertOk(response, "add the parcel to your account");
  return (await response.json()).trackedParcel?.parcelId ?? null;
}

// InPost gives the photo directly to the parcel's owner.
// Any other account must hold the parcel in its list and supply the delivery postcode.
async function getPhoto(parcel, postcode) {
  const own = await callPhoto(`/global/api/v1/images/${parcel}/proof-of-delivery/file?country=UK`);
  if (own.ok) {
    return photoResult(own);
  }
  if (!isMissing(own)) {
    assertOk(own, "send the photo");
  }

  let parcelId = await findParcelId(parcel);
  if (!postcode) {
    return { status: "postcode", willAdd: parcelId === null };
  }
  parcelId ??= await addParcel(parcel);
  if (!parcelId) {
    return { status: "none" };
  }
  const query = new URLSearchParams({ postalCode: postcode });
  const observed = await callPhoto(
    `/global/api/v1/parcels/${encodeURIComponent(parcelId)}/proof-of-delivery/file?${query}`
  );
  if (observed.ok) {
    return photoResult(observed);
  }
  if (isMissing(observed)) {
    return { status: "none" };
  }
  assertOk(observed, "send the photo. Check the postcode");
}

async function handleMessage(message, sender) {
  try {
    switch (message.type) {
      case "photo":
        if (!/^[A-Za-z0-9]{8,40}$/.test(message.parcel)) {
          throw new Error("The parcel number is not valid.");
        }
        return await getPhoto(message.parcel, message.postcode);
      case "login":
        await startLogin(sender.tab);
        return { status: "login-started" };
      case "logout":
        await browser.storage.local.remove(["tokens", "pendingLogin", "deviceId"]);
        return { status: "login" };
    }
  } catch (e) {
    if (e instanceof LoginRequired) {
      await browser.storage.local.remove("tokens");
      return { status: "login" };
    }
    return { status: "error", message: e.message };
  }
}

browser.runtime.onMessage.addListener(handleMessage);
browser.webRequest.onBeforeRequest.addListener(
  keepLoginAfterGoogle,
  { urls: [`${ACCOUNT}/#*`], types: ["main_frame"] },
  ["blocking"]
);
browser.webRequest.onBeforeRequest.addListener(
  (details) => void finishLogin(details),
  { urls: [`${REDIRECT_URI}*`], types: ["main_frame"] }
);
browser.webRequest.onBeforeRequest.addListener(
  (details) => void reportDashboard(details),
  { urls: [`${DASHBOARD}/*`], types: ["main_frame"] }
);
