// Runs the plugin in a headless Firefox with a throwaway profile, against a mock InPost server.
// Usage: node test.mjs [private]
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import path from "node:path";
import zlib from "node:zlib";
import { Marionette } from "./marionette.mjs";

const root = path.dirname(new URL(import.meta.url).pathname);
const work = mkdtempSync(path.join(root, "run-"));
const PRIVATE = process.argv[2] === "private";
const PORT = PRIVATE ? 38475 : 38471;
const MARIONETTE_PORT = PORT + 1;
const ORIGIN = `http://127.0.0.1:${PORT}`;
const PARCEL = "JJD0000000000000001";

function png(width, height) {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(zlib.crc32(body), body.length + 4);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(width * 3, 0x66)]);
  const pixels = zlib.deflateSync(Buffer.concat(Array(height).fill(row)));
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", header), chunk("IDAT", pixels), chunk("IEND", Buffer.alloc(0)),
  ]);
}

const server = { mode: "own", login: "direct", challenge: null, access: 0, refreshes: 0, added: false, postcode: null, log: [] };
// The card copies the InPost layout: a height limit with centred content.
const page = `<!DOCTYPE html><html><head><style>
.card { display: flex; flex-direction: column; justify-content: center; max-height: 480px; width: 380px; padding: 64px; margin-top: 200px; }
</style></head><body><main><div class="card"><h2>It's delivered</h2><div class="mt-4">
<a href="https://inpost.co.uk/app" data-testid="button">See your delivered photo in the app</a>
</div></div><p id="after">After the card</p></main></body></html>`;

// Models InPost's login page: Google returns to the root address, and the root address starts a merchant login.
const loginPage = `<!DOCTYPE html><html><body><button id="google" onclick="window.open('/google', '_blank', 'width=500,height=600')">Google</button><script>
const id_token = new URLSearchParams(location.hash.slice(1)).get("id_token");
if (id_token) {
  new BroadcastChannel("google-auth").postMessage({ type: "google-auth", id_token });
  window.close();
} else {
  new BroadcastChannel("google-auth").onmessage = async (event) => {
    const reply = await fetch("/google-login", { method: "POST", body: event.data.id_token });
    location.href = await reply.text();
  };
}
</script></body></html>`;

const mock = http.createServer(async (req, res) => {
  const url = new URL(req.url, ORIGIN);
  let body = "";
  for await (const part of req) body += part;
  const send = (status, type, data) => {
    res.writeHead(status, {
      "Content-Type": type,
      "Content-Security-Policy": "default-src 'none'; img-src * data:; style-src 'self' 'unsafe-inline'",
    });
    res.end(data);
  };
  const json = (status, data) => send(status, "application/json", JSON.stringify(data));
  if (url.pathname === "/tracking/result") return send(200, "text/html", page);
  if (url.pathname === "/favicon.ico") return send(404, "text/plain", "");
  if (url.pathname === "/auth") {
    res.writeHead(200, { "Content-Type": "text/html" });
    return res.end(loginPage);
  }
  if (url.pathname === "/google-login") return send(200, "text/plain", body === "google-token" ? server.returnTo : "/auth");
  const redirects = {
    "/google": [302, "/#access_token=a&id_token=google-token"],
    "/": [307, "/dashboard/start"],
    "/dashboard/start": [307, "/oauth2/authorize?client_id=merchant-self-service&state=m"],
  };
  if (redirects[url.pathname]) {
    const [status, target] = redirects[url.pathname];
    res.writeHead(status, { Location: ORIGIN + target });
    return res.end();
  }
  if (url.pathname === "/dashboard") {
    res.writeHead(307, { Location: "/dashboard/signin" });
    return res.end();
  }
  if (url.pathname === "/callback" || url.pathname === "/dashboard/signin") return send(200, "text/html", url.pathname);
  if (url.pathname === "/oauth2/authorize") {
    const merchant = url.searchParams.get("client_id") === "merchant-self-service";
    if (server.login === "google") {
      server.returnTo = merchant ? "/dashboard" : `/callback?code=good&state=${url.searchParams.get("state")}`;
      if (!merchant) server.challenge = url.searchParams.get("code_challenge");
      res.writeHead(302, { Location: `/auth?client_id=${url.searchParams.get("client_id")}` });
      return res.end();
    }
    server.challenge = url.searchParams.get("code_challenge");
    const callback = `/callback?code=good&state=${url.searchParams.get("state")}`;
    const target = server.login === "lost" ? "/dashboard" : callback;
    if (server.login === "slow") {
      return send(200, "text/html", `<meta http-equiv="refresh" content="4;url=${target}">`);
    }
    res.writeHead(302, { Location: target });
    return res.end();
  }
  if (url.pathname === "/global/oauth2/token") {
    const form = new URLSearchParams(body);
    const byCode = form.get("grant_type") === "authorization_code" && form.get("code") === "good" &&
      createHash("sha256").update(form.get("code_verifier")).digest("base64url") === server.challenge;
    const byRefresh = form.get("grant_type") === "refresh_token" && form.get("refresh_token") === `r${server.access}`;
    if (!byCode && !byRefresh) return json(400, { error: "invalid_grant" });
    if (byRefresh) server.refreshes++;
    server.access++;
    return json(200, { access_token: `a${server.access}`, refresh_token: `r${server.access}`, id_token: "i", expires_in: 3600 });
  }
  server.log.push(`${req.method} ${url.pathname}`);
  if (req.headers.authorization !== `Bearer a${server.access}` || ["expired", "rejected"].includes(server.mode)) {
    if (server.mode === "expired") server.mode = "own";
    return json(401, {});
  }
  if (url.pathname.startsWith("/global/api/v1/images/")) {
    if (server.mode === "own") return send(200, "image/png", png(400, 533));
    if (server.mode === "broken") return json(500, {});
    return json(404, { code: "RESOURCE_NOT_FOUND" });
  }
  if (url.pathname.startsWith("/v4/parcels/tracked/")) {
    return server.added ? json(200, { parcelId: "id/1" }) : json(404, {});
  }
  if (url.pathname === "/v4/parcels/observed") {
    server.added = JSON.parse(body).shipmentNumber === PARCEL;
    return json(200, { trackedParcel: { parcelId: "id/1" } });
  }
  if (url.pathname === "/global/api/v1/parcels/id%2F1/proof-of-delivery/file") {
    server.postcode = url.searchParams.get("postalCode");
    return server.mode === "nophoto" ? json(404, {}) : send(200, "image/png", png(400, 533));
  }
  json(404, {});
});

function testCopy() {
  const dir = path.join(work, "plugin");
  cpSync(path.join(root, "../plugin/src"), dir, { recursive: true });
  const edit = (name, change) => {
    const file = path.join(dir, name);
    writeFileSync(file, change(readFileSync(file, "utf8")));
  };
  const local = (text) => text.replaceAll(/https:\/\/(api-inmobile-uk\.easypack24\.net|account\.inpost-group\.com)/g, ORIGIN);
  edit("background.js", (t) => local(t).replace("urls: [`${REDIRECT_URI}*`]", 'urls: ["http://127.0.0.1/callback*"]')
    .replace("urls: [`${ACCOUNT}/#*`]", 'urls: ["http://127.0.0.1/#*"]')
    .replace("urls: [`${DASHBOARD}/*`]", 'urls: ["http://127.0.0.1/dashboard*"]'));
  edit("manifest.json", (t) => t.replaceAll(/https:\/\/[a-z0-9.-]+\/\*/g, "http://127.0.0.1/*"));
  return dir;
}

const text = "return document.querySelector('#inpost-photo-box')?.textContent";
const PHOTO = "const i = document.querySelector('#inpost-photo-box img'); return !!i && i.complete && i.naturalWidth === 400";
const has = (words) => `return !!document.querySelector('#inpost-photo-box')?.textContent.includes(${JSON.stringify(words)})`;
const click = (words) => `[...document.querySelectorAll('#inpost-photo-box button')].find((b) => b.textContent.includes(${JSON.stringify(words)})).click()`;
const submit = "document.querySelector('#inpost-photo-box input').value = ' sw1a 1aa '; document.querySelector('#inpost-photo-box form').requestSubmit()";

let failed = 0;
async function check(name, action) {
  try {
    await action();
    console.log(`ok    ${name}`);
  } catch (e) {
    failed++;
    console.log(`FAIL  ${name}: ${e.message}`);
  }
}
const assert = (condition, message) => {
  if (!condition) throw new Error(message);
};

const profile = path.join(work, "profile");
mkdirSync(profile);
writeFileSync(path.join(profile, "user.js"), `user_pref("marionette.port", ${MARIONETTE_PORT});\nuser_pref("datareporting.policy.dataSubmissionEnabled", false);\nuser_pref("extensions.background.idle.timeout", 1000);\nuser_pref("dom.disable_open_during_load", false);\n`);
await new Promise((r) => mock.listen(PORT, "127.0.0.1", r));
const firefox = spawn("firefox", ["--headless", "--no-remote", "--marionette", "--profile", profile], { stdio: "ignore" });
const deadline = setTimeout(() => { firefox.kill(); console.log("FAIL  time limit"); process.exit(1); }, 57000);

try {
  const m = await Marionette.connect(MARIONETTE_PORT);
  await m.send("WebDriver:NewSession", { capabilities: {} });
  const plugin = testCopy();
  if (PRIVATE) {
    const { handle } = await m.send("WebDriver:NewWindow", { type: "window", private: true });
    await m.send("WebDriver:SwitchToWindow", { handle });
  }
  const open = () => m.send("WebDriver:Navigate", { url: `${ORIGIN}/tracking/result?parcel_code=${PARCEL}` });
  const reset = (mode, added = false) => Object.assign(server, { mode, added, postcode: null, log: [] });

  if (PRIVATE) {
    await check("does not run in a private window without permission", async () => {
      const { value: id } = await m.send("Addon:Install", { path: plugin, temporary: true });
      await open();
      await new Promise((r) => setTimeout(r, 2000));
      assert(await m.run("return !document.querySelector('#inpost-photo-box')"), "the plugin ran");
      await m.send("Addon:Uninstall", { id });
    });
  }
  await m.send("Addon:Install", { path: plugin, temporary: true, allowPrivateBrowsing: PRIVATE });
  const windows = (await m.send("WebDriver:GetWindowHandles")).length;

  await check("shows the login button without a login", async () => {
    await open();
    await m.until(has("Log in to InPost"), "login button");
    assert(server.log.length === 0, `the plugin called the API without a login: ${server.log}`);
  });
  await check("logs in with PKCE, closes the login tab and shows the photo", async () => {
    await m.run(click("Log in"));
    await m.until(PHOTO, "photo");
    assert((await m.send("WebDriver:GetWindowHandles")).length === windows, "the login tab is still open");
    assert(await m.run("return getComputedStyle(document.querySelector('main a')).display === 'none'"), "the app link is still visible");
  });
  await check("keeps the photo and the heading inside the card", async () => {
    const [card, heading, box, after] = JSON.parse(await m.run(`return JSON.stringify(['.card', 'h2', '#inpost-photo-box', '#after']
      .map((s) => document.querySelector(s).getBoundingClientRect()).map((r) => [r.top, r.bottom]))`));
    assert(heading[0] >= card[0] && box[1] <= card[1] && after[0] >= card[1],
      `card ${card}, heading ${heading}, box ${box}, after ${after}`);
  });
  await check("shows the photo again after a reload without a new login", async () => {
    await open();
    await m.until(PHOTO, "photo");
  });
  await check("refreshes a rejected token one time", async () => {
    reset("expired");
    const before = server.refreshes;
    await open();
    await m.until(PHOTO, "photo");
    assert(server.refreshes === before + 1, `refreshes: ${server.refreshes - before}`);
  });
  await check("asks for the postcode and adds the parcel only after the user submits", async () => {
    reset("other");
    await open();
    await m.until(has("not in your InPost account"), "postcode form");
    assert(!server.log.some((l) => l.startsWith("POST")), "the plugin added the parcel too early");
    await m.run(submit);
    await m.until(PHOTO, "photo");
    assert(server.postcode === "SW1A 1AA", `postcode: ${server.postcode}`);
  });
  await check("does not add a parcel that is already in the account", async () => {
    reset("other", true);
    await open();
    await m.until(has("Enter the delivery postcode to see"), "postcode form");
    await m.run(submit);
    await m.until(PHOTO, "photo");
    assert(!server.log.some((l) => l.startsWith("POST")), "the plugin added the parcel again");
  });
  await check("reports a parcel without a photo", async () => {
    reset("nophoto", true);
    await open();
    await m.until(has("Enter the delivery postcode"), "postcode form");
    await m.run(submit);
    await m.until(has("no photo for this parcel"), "message");
  });
  await check("reports a server error and recovers on retry", async () => {
    reset("broken");
    await open();
    await m.until(has("error 500"), "error message");
    reset("own");
    await m.run(click("Try again"));
    await m.until(PHOTO, "photo");
  });
  await check("follows a page change without a reload", async () => {
    await m.run("history.pushState({}, '', '/tracking'); document.querySelector('main').append('x')");
    await m.until("return !document.querySelector('#inpost-photo-box')", "box removal");
  });
  await check("reports an API that rejects a valid login", async () => {
    reset("rejected");
    await open();
    await m.until(has("error 401"), "error message");
  });
  await check("logs out", async () => {
    reset("own");
    await open();
    await m.until(PHOTO, "photo");
    await m.run(click("Log out"));
    await m.until(has("Log in to InPost"), "login button");
    await open();
    await m.until(has("Log in to InPost"), "login button after a reload");
  });
  const loginAgain = async (login) => {
    server.login = login;
    reset("own");
    await open();
    await m.until(has("Log in to InPost"), "login button");
    await m.run(click("Log in"));
  };
  const loginTabClosed = async () =>
    assert((await m.send("WebDriver:GetWindowHandles")).length === windows, "the login tab is still open");
  await check("completes a login that outlasts the background script", async () => {
    await loginAgain("slow");
    await new Promise((r) => setTimeout(r, 4500));
    await m.until(PHOTO, "photo");
    await loginTabClosed();
    await m.run(click("Log out"));
  });
  await check("completes a Google login", async () => {
    const before = await m.send("WebDriver:GetWindowHandles");
    const { value: home } = await m.send("WebDriver:GetWindowHandle");
    await loginAgain("google");
    let tab;
    for (let i = 0; i < 30 && !tab; i++) {
      await new Promise((r) => setTimeout(r, 100));
      tab = (await m.send("WebDriver:GetWindowHandles")).find((h) => !before.includes(h));
    }
    await m.send("WebDriver:SwitchToWindow", { handle: tab });
    await m.until("return !!document.querySelector('#google')", "Google button");
    await new Promise((r) => setTimeout(r, 1500));
    await m.run("document.querySelector('#google').click()");
    await new Promise((r) => setTimeout(r, 1500));
    await m.send("WebDriver:SwitchToWindow", { handle: home });
    await m.until(PHOTO, "photo");
    await loginTabClosed();
    await m.run(click("Log out"));
  });
  await check("reports a login that ends on the dashboard", async () => {
    await loginAgain("lost");
    await m.until(has("did not return to the tracking page"), "message");
  });
  await m.send("Marionette:Quit", { flags: ["eForceQuit"] }).catch(() => {});
} finally {
  clearTimeout(deadline);
  firefox.kill();
  mock.close();
  mock.closeAllConnections();
}
await new Promise((r) => setTimeout(r, 500));
rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
console.log(failed ? `${failed} failed` : "all passed");
process.exit(failed ? 1 : 0);
