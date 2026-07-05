#!/usr/bin/env node

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import readline from "node:readline";
import { stdin as input, stdout as output } from "node:process";

const DEFAULT_BASE_URL = "https://jjz.jtgl.beijing.gov.cn:2443/pro/";
const DEFAULT_AUTH_BASE_URL = "https://jjz.jtgl.beijing.gov.cn:2443/auth/";
const DEFAULT_BJT_AUTH_BASE_URL = "https://bjt.beijing.gov.cn/renzheng/";
const DEFAULT_BJT_ENTRY_URL =
  "https://bjt.beijing.gov.cn/renzheng/open/m/login/goUserLogin?client_id=100100001423&redirect_uri=https%3A%2F%2Fssp.jtgl.beijing.gov.cn%2Fsso%2Fcallback%2Fuserauth&response_type=code&scope=user_info&state=100009";
const DEFAULT_SSO_CALLBACK_ENDPOINT = "https://ssp.jtgl.beijing.gov.cn/sso/callback/userauth";
const DEFAULT_SSO_STATE = "100009";
const DEFAULT_LOGIN_STATE = "101000004071";
const DEFAULT_JJZ_APP_ID = "300003";
const DEFAULT_JJZ_USER_TYPE = "Z";
const DEFAULT_JJZ_SOURCE = "99c4g1a438jgf412sa3xvckd43256h7g";
const SESSION_FILE = ".jjz-session.local.json";
const DEFAULT_USER_AGENT =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Html5Plus/1.0 (Immersed/62) uni-app";

const COMMANDS = new Set(["state", "apply", "auto", "login", "logout", "token"]);

async function main() {
  loadDotEnv();
  const { command, options } = parseArgs(process.argv.slice(2));

  if (options.help || !command) {
    printHelp();
    return;
  }

  if (command === "login") {
    await login(options);
    return;
  }

  if (command === "logout") {
    logout();
    return;
  }

  if (command === "token") {
    printToken();
    return;
  }

  const client = new JjzClient({
    baseUrl: readOption(options, "base-url", "JJZ_BASE_URL", DEFAULT_BASE_URL),
    auth: resolveAuth(options),
    userAgent: readOption(options, "user-agent", "JJZ_USER_AGENT", DEFAULT_USER_AGENT),
  });

  if (command === "state") {
    const state = await client.stateList();
    printJson(summarizeState(state));
    return;
  }

  if (command === "apply") {
    await apply(client, options);
    return;
  }

  if (command === "auto") {
    await auto(client, options);
    return;
  }

  throw new Error(`Unknown command: ${command}`);
}

async function login(options) {
  const ssoToken = await loginBjtAndFetchSsoToken(options);

  const state = readOption(options, "state", "JJZ_LOGIN_STATE", DEFAULT_LOGIN_STATE);
  const authBaseUrl = readOption(options, "auth-base-url", "JJZ_AUTH_BASE_URL", DEFAULT_AUTH_BASE_URL);
  const userAgent = readOption(options, "user-agent", "JJZ_USER_AGENT", DEFAULT_USER_AGENT);
  const loginPageUrl = buildJjzLoginPageUrl({ ssoToken, options, authBaseUrl });
  const cookies = new CookieJar();

  const pageResponse = await fetch(loginPageUrl, {
    method: "GET",
    headers: {
      Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      "Accept-Language": "zh-CN,zh-Hans;q=0.9",
      "User-Agent": userAgent,
    },
  });
  cookies.store(pageResponse);
  if (!pageResponse.ok) {
    throw new Error(`login_h5_byUserCenter.html failed (${pageResponse.status}).`);
  }

  const url = new URL(`userController/loginUserByUserCenter?state=${encodeURIComponent(state)}`, normalizeBaseUrl(authBaseUrl));

  const response = await fetch(url, {
    method: "POST",
    headers: {
      Accept: "*/*",
      "Accept-Language": "zh-CN,zh-Hans;q=0.9",
      "Content-Type": "application/json",
      Cookie: cookies.header(),
      Origin: "https://jjz.jtgl.beijing.gov.cn:2443",
      Referer: loginPageUrl.toString(),
      source: readOption(options, "source", "JJZ_SOURCE", DEFAULT_JJZ_SOURCE),
      "User-Agent": userAgent,
    },
    body: JSON.stringify({ token: ssoToken, state }),
  });

  const result = await readJsonResponse(response, "loginUserByUserCenter");
  const auth = result.data?.accessToken || result.data?.bjtToken;
  if (!auth) throw new Error("Login succeeded but no accessToken/bjtToken was returned.");

  saveSession({
    auth,
    loginAt: new Date().toISOString(),
    source: "loginUserByUserCenter",
    certLevel: result.data?.certLevel,
    mobile: maskPhone(result.data?.mobile || ""),
  });

  console.log(`Saved JJZ session to ${SESSION_FILE}: ${maskId(auth)}`);
}

function buildJjzLoginPageUrl({ ssoToken, options, authBaseUrl }) {
  const loginPageUrl = new URL("../login_h5_byUserCenter.html", normalizeBaseUrl(authBaseUrl));
  loginPageUrl.searchParams.set("token", ssoToken);
  loginPageUrl.searchParams.set("appId", readOption(options, "app-id", "JJZ_APP_ID", DEFAULT_JJZ_APP_ID));
  loginPageUrl.searchParams.set("userType", readOption(options, "user-type", "JJZ_USER_TYPE", DEFAULT_JJZ_USER_TYPE));
  return loginPageUrl;
}

async function loginBjtAndFetchSsoToken(options) {
  const userIdentity = readOption(options, "mobile", "BJT_MOBILE") || (await ask("北京通手机号: "));
  const password = readOption(options, "password", "BJT_PASSWORD") || (await askHidden("北京通密码: "));
  const bjtBaseUrl = normalizeBaseUrl(readOption(options, "bjt-auth-base-url", "BJT_AUTH_BASE_URL", DEFAULT_BJT_AUTH_BASE_URL));
  const cookies = new CookieJar();
  const userAgent = readOption(options, "user-agent", "JJZ_USER_AGENT", DEFAULT_USER_AGENT);

  const entryUrl = new URL(readOption(options, "bjt-entry-url", "BJT_ENTRY_URL", DEFAULT_BJT_ENTRY_URL));
  const entryResponse = await fetch(entryUrl, {
    method: "GET",
    redirect: "manual",
    headers: { Accept: "*/*", "User-Agent": userAgent },
  });
  cookies.store(entryResponse);
  const loginLocation = entryResponse.headers.get("location");
  const loginUrl = new URL(readOption(options, "bjt-login-url", "BJT_LOGIN_URL", loginLocation || "https://portal.bjt.beijing.gov.cn/m/index.html"));
  const pubKey = readOption(options, "pub-key", "BJT_PUB_KEY", loginUrl.searchParams.get("pubKey"));
  if (!pubKey) throw new Error("Could not find pubKey from Beijing login redirect. Pass --pub-key only if you know it.");

  const captchaUrl = new URL(`common/generateCaptcha?${Date.now()}`, bjtBaseUrl);
  const captchaResponse = await fetch(captchaUrl, {
    method: "GET",
    headers: {
      Accept: "image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8",
      Cookie: cookies.header(),
      Referer: loginUrl.toString(),
      "User-Agent": userAgent,
    },
  });
  cookies.store(captchaResponse);
  if (!captchaResponse.ok) throw new Error(`generateCaptcha failed (${captchaResponse.status}).`);
  const captchaDataUrl = `data:image/jpeg;base64,${Buffer.from(await captchaResponse.arrayBuffer()).toString("base64")}`;
  console.log(`图形验证码 URL:\n${captchaDataUrl}`);

  const captcha = readOption(options, "captcha", "BJT_CAPTCHA") || (await ask("请输入验证码: "));
  const encryptData = encryptBjtLoginPayload({ userIdentity, password, pubKey });
  const loginResponse = await fetch(new URL("inner/m/login/doUserLoginByPwd", bjtBaseUrl), {
    method: "POST",
    headers: {
      Accept: "application/json, text/plain, */*",
      "Accept-Language": "zh-CN,zh-Hans;q=0.9",
      "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8",
      Cookie: cookies.header(),
      Origin: "https://portal.bjt.beijing.gov.cn",
      Referer: loginUrl.toString(),
      "User-Agent": userAgent,
      "X-Requested-With": "XMLHttpRequest",
    },
    body: new URLSearchParams({ encryptData, captcha }).toString(),
  });
  cookies.store(loginResponse);

  const loginResult = await readJsonResponse(loginResponse, "doUserLoginByPwd", { metaCode: true });
  const redirectUrl = loginResult.data?.redirectUrl;
  if (!redirectUrl) throw new Error("Beijing login succeeded but no redirectUrl was returned.");

  const parsedRedirect = new URL(redirectUrl);
  const code = parsedRedirect.searchParams.get("code");
  const state = parsedRedirect.searchParams.get("state") || DEFAULT_SSO_STATE;
  if (!code) throw new Error("Beijing login redirectUrl did not contain code.");

  return fetchSsoToken({ code, state, options });
}

function encryptBjtLoginPayload({ userIdentity, password, pubKey }) {
  const encryptedPwd = crypto.createHash("md5").update(password).digest("hex");
  const payload = JSON.stringify({ userIdentity, encryptedPwd, resetFlag: false });
  const normalizedPubKey = normalizePublicKey(pubKey);
  const publicKey = `-----BEGIN PUBLIC KEY-----\n${normalizedPubKey.match(/.{1,64}/g).join("\n")}\n-----END PUBLIC KEY-----`;
  return crypto.publicEncrypt({ key: publicKey, padding: crypto.constants.RSA_PKCS1_PADDING }, Buffer.from(payload)).toString("base64");
}

function normalizePublicKey(pubKey) {
  return pubKey
    .replace(/-----BEGIN PUBLIC KEY-----|-----END PUBLIC KEY-----/g, "")
    .replace(/\s/g, "+")
    .replace(/[^A-Za-z0-9+/=]/g, "");
}

async function fetchSsoToken({ code, state, options }) {
  const endpoint = readOption(options, "sso-callback-endpoint", "JJZ_SSO_CALLBACK_ENDPOINT", DEFAULT_SSO_CALLBACK_ENDPOINT);
  const url = new URL(endpoint);
  url.searchParams.set("code", code);
  url.searchParams.set("state", state);

  const response = await fetch(url, {
    method: "GET",
    redirect: "manual",
    headers: {
      Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      "Accept-Language": "zh-CN,zh-Hans;q=0.9",
      Referer: "https://portal.bjt.beijing.gov.cn/",
      "User-Agent": readOption(options, "user-agent", "JJZ_USER_AGENT", DEFAULT_USER_AGENT),
    },
  });

  const location = response.headers.get("location");
  const tokenFromLocation = extractTokenFromUrl(location);
  if (tokenFromLocation) return tokenFromLocation;

  const tokenFromUrl = extractTokenFromUrl(response.url);
  if (tokenFromUrl) return tokenFromUrl;

  const text = await response.text();
  const tokenFromBody = extractTokenFromText(text);
  if (tokenFromBody) return tokenFromBody;

  throw new Error(`Could not obtain SSO token from callback response (${response.status}).`);
}

function logout() {
  if (fs.existsSync(SESSION_FILE)) {
    fs.unlinkSync(SESSION_FILE);
    console.log(`Removed ${SESSION_FILE}.`);
    return;
  }
  console.log("No saved session found.");
}

function printToken() {
  const session = readSession();
  if (!session?.auth) {
    console.log("No saved token. Run jjz login --mobile <phone>, or set JJZ_AUTH.");
    return;
  }
  printJson({
    auth: maskId(session.auth),
    loginAt: session.loginAt,
    source: session.source,
    mobile: session.mobile,
    certLevel: session.certLevel,
  });
}

async function auto(client, options) {
  const state = await client.stateList();
  const vehicle = selectVehicle(state, options);
  const active = latestPermit(vehicle);

  console.log(`Vehicle: ${maskPlate(vehicle.hphm)} (${vehicle.hpzl})`);
  if (active) {
    console.log(`Current permit: ${active.blztmc || active.blzt} ${active.yxqs || ""} ${active.yxqz || ""}`);
  }

  if (active && ["审核中", "审核通过(待生效)"].includes(active.blztmc)) {
    console.log("Skip: an active, pending, or in-review permit already exists.");
    return;
  }

  if (active?.blztmc === "审核通过(生效中)" && !isExpiringWithin(active.yxqz, options)) {
    console.log("Skip: the current permit is still valid and not close to expiry.");
    return;
  }

  await apply(client, options, { state, vehicle });
}

async function apply(client, options, known = {}) {
  const state = known.state || (await client.stateList());
  const vehicle = known.vehicle || selectVehicle(state, options);

  const hphm = readOption(options, "hphm", "JJZ_HPHM", vehicle.hphm);
  const hpzl = readOption(options, "hpzl", "JJZ_HPZL", vehicle.hpzl || "02");
  const jjzzl = readOption(options, "jjzzl", "JJZ_JJZZL", "02");

  await client.applyVehicleCheck({ hphm, hpzl });
  const driver = await client.getJsrxx();
  await client.applyCheckNum({
    jsrxm: readOption(options, "jsrxm", "JJZ_JSRXM", driver.data?.jsrxm),
    jszh: readOption(options, "jszh", "JJZ_JSZH", driver.data?.jszh),
    dabh: readOption(options, "dabh", "JJZ_DABH", driver.data?.dabh || ""),
    txrxx: readJsonOption(options, "txrxx", "JJZ_TXRXX", []),
    txrkg: readOption(options, "txrkg", "JJZ_TXRKG", "0"),
    wtxr: readOption(options, "wtxr", "JJZ_WTXR", ""),
  });

  const vId = String(readOption(options, "vid", "JJZ_VID", vehicle.vId || vehicle.vid));
  await client.checkInputRoadInfo({ vId });
  const handle = await client.checkHandle({ vId, jjzzl, hphm });
  const date = readOption(options, "date", "JJZ_DATE", handle.data?.jjrqs?.[0]);

  const payload = buildApplyPayload({
    options,
    state,
    vehicle,
    driver: driver.data || {},
    hphm,
    hpzl,
    jjzzl,
    vId,
    date,
  });
  validateApplyPayload(payload);

  console.log("Prepared application:");
  printJson(redactPayload(payload));

  if (!options.yes) {
    console.log("Dry run only. Re-run with --yes to submit insertApplyRecord.");
    return;
  }

  const result = await client.insertApplyRecord(payload);
  printJson(result);
}

function buildApplyPayload({ options, state, vehicle, driver, hphm, hpzl, jjzzl, vId, date }) {
  if (!date) throw new Error("No application date available. Pass --date YYYY-MM-DD.");

  const data = state.data || {};
  const base = {
    vId,
    hphm,
    hpzl,
    ylzsfkb: vehicle.ylzsfkb ?? true,
    elzsfkb: vehicle.elzsfkb ?? true,
    elzqyms: readOption(options, "elzqyms", "JJZ_ELZQYMS", data.elzqyms),
    ylzqyms: readOption(options, "ylzqyms", "JJZ_YLZQYMS", data.ylzqyms),
    elzmc: readOption(options, "elzmc", "JJZ_ELZMC", data.elzmc),
    ylzmc: readOption(options, "ylzmc", "JJZ_YLZMC", data.ylzmc),
    cllx: readOption(options, "cllx", "JJZ_CLLX", vehicle.cllx || "01"),
    jjzzl,
    jsrxm: readOption(options, "jsrxm", "JJZ_JSRXM", driver.jsrxm),
    jszh: readOption(options, "jszh", "JJZ_JSZH", driver.jszh),
    dabh: readOption(options, "dabh", "JJZ_DABH", driver.dabh || ""),
    txrxx: readJsonOption(options, "txrxx", "JJZ_TXRXX", []),
    jjrq: date,
    area: readOption(options, "area", "JJZ_AREA", ""),
    jjdq: readOption(options, "jjdq", "JJZ_JJDQ", ""),
    xxdz: readOption(options, "xxdz", "JJZ_XXDZ", ""),
    jjdzgdwd: readOption(options, "jjdzgdwd", "JJZ_JJDZGDWD", ""),
    jjdzgdjd: readOption(options, "jjdzgdjd", "JJZ_JJDZGDJD", ""),
    jingState: readOption(options, "jing-state", "JJZ_JING_STATE", ""),
    jjmd: readOption(options, "jjmd", "JJZ_JJMD", "01"),
    jjmdmc: readOption(options, "jjmdmc", "JJZ_JJMDMC", "自驾旅游"),
    sqdzgdjd: readOption(options, "sqdzgdjd", "JJZ_SQDZGDJD", ""),
    sqdzgdwd: readOption(options, "sqdzgdwd", "JJZ_SQDZGDWD", ""),
    sfzj: readOption(options, "sfzj", "JJZ_SFZJ", "0"),
    jjlk: readOption(options, "jjlk", "JJZ_JJLK", ""),
    jjlkmc: readOption(options, "jjlkmc", "JJZ_JJLKMC", ""),
    jjlkgdjd: readOption(options, "jjlkgdjd", "JJZ_JJLKGDJD", ""),
    jjlkgdwd: readOption(options, "jjlkgdwd", "JJZ_JJLKGDWD", ""),
    zjxxdz: readOption(options, "zjxxdz", "JJZ_ZJXXDZ", ""),
    zjxxdzgdjd: readOption(options, "zjxxdzgdjd", "JJZ_ZJXXDZGDJD", ""),
    zjxxdzgdwd: readOption(options, "zjxxdzgdwd", "JJZ_ZJXXDZGDWD", ""),
  };

  const overrideFile = readOption(options, "payload", "JJZ_PAYLOAD");
  if (!overrideFile) return base;

  const overrides = JSON.parse(fs.readFileSync(path.resolve(overrideFile), "utf8"));
  return { ...base, ...overrides };
}

function validateApplyPayload(payload) {
  const required = ["vId", "hphm", "hpzl", "jjzzl", "jsrxm", "jszh", "jjrq", "area", "jjdq", "xxdz", "sqdzgdjd", "sqdzgdwd", "jjmd", "jjmdmc", "jjlk", "jjlkmc"];
  const missing = required.filter((key) => payload[key] == null || payload[key] === "");
  if (missing.length) {
    throw new Error(`Missing required application fields: ${missing.join(", ")}. Pass them as options, env vars, or --payload JSON.`);
  }
}

class JjzClient {
  constructor({ baseUrl, auth, userAgent }) {
    if (!auth) throw new Error("Missing Authorization. Run jjz login --mobile <phone>, pass --auth, or set JJZ_AUTH.");
    this.baseUrl = normalizeBaseUrl(baseUrl);
    this.auth = auth;
    this.userAgent = userAgent;
  }

  stateList() {
    return this.post("applyRecordController/stateList", {});
  }

  applyVehicleCheck(body) {
    return this.post("applyRecordController/applyVehicleCheck", body);
  }

  getJsrxx() {
    return this.post("applyRecordController/getJsrxx", {});
  }

  applyCheckNum(body) {
    return this.post("applyRecordController/applyCheckNum", body);
  }

  checkInputRoadInfo(body) {
    return this.post("applyRecordController/checkInputRoadInfo", body);
  }

  checkHandle(body) {
    return this.post("applyRecordController/checkHandle", body);
  }

  insertApplyRecord(body) {
    return this.post("applyRecordController/insertApplyRecord", body);
  }

  async post(endpoint, body) {
    const url = new URL(endpoint, this.baseUrl).toString();
    const response = await fetch(url, {
      method: "POST",
      headers: {
        Accept: "*/*",
        "Accept-Language": "zh-CN,zh-Hans;q=0.9",
        Authorization: this.auth,
        "Content-Type": "application/json",
        Origin: "https://jjz.jtgl.beijing.gov.cn:2443",
        Referer: "https://jjz.jtgl.beijing.gov.cn:2443/H5_NewUC/",
        "User-Agent": this.userAgent,
      },
      body: JSON.stringify(body),
    });

    const json = await readJsonResponse(response, endpoint);
    return json;
  }
}

async function readJsonResponse(response, endpoint, options = {}) {
  const text = await response.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error(`${endpoint} returned non-JSON response (${response.status}): ${text.slice(0, 200)}`);
  }

  const code = options.metaCode ? json.meta?.code : json.code;
  const okCode = options.metaCode ? String(code) === "0" : code === 200;
  if (!response.ok || !okCode) {
    const message = options.metaCode ? json.meta?.message : json.msg || json.message;
    throw new Error(`${endpoint} failed (${response.status}/${code}): ${message || text}`);
  }

  return json;
}

function selectVehicle(state, options) {
  const vehicles = state.data?.bzclxx || [];
  if (!vehicles.length) throw new Error("No vehicle found in stateList response.");

  const hphm = readOption(options, "hphm", "JJZ_HPHM");
  if (!hphm) return vehicles[0];

  const vehicle = vehicles.find((item) => item.hphm === hphm);
  if (!vehicle) throw new Error(`Vehicle ${maskPlate(hphm)} was not found in stateList response.`);
  return vehicle;
}

function latestPermit(vehicle) {
  const permits = [...(vehicle.ecbzxx || []), ...(vehicle.bzxx || [])];
  return permits.sort((a, b) => String(b.sqsj || "").localeCompare(String(a.sqsj || "")))[0];
}

function summarizeState(state) {
  const data = state.data || {};
  return {
    code: state.code,
    msg: state.msg,
    permitTypes: {
      ylzmc: data.ylzmc,
      ylzqyms: data.ylzqyms,
      elzmc: data.elzmc,
      elzqyms: data.elzqyms,
    },
    vehicles: (data.bzclxx || []).map((vehicle) => ({
      vId: vehicle.vId || vehicle.vid,
      hphm: maskPlate(vehicle.hphm),
      hpzl: vehicle.hpzl,
      cllx: vehicle.cllx,
      ylzsfkb: vehicle.ylzsfkb,
      elzsfkb: vehicle.elzsfkb,
      latestPermit: latestPermit(vehicle)
        ? {
            blzt: latestPermit(vehicle).blzt,
            blztmc: latestPermit(vehicle).blztmc,
            yxqs: latestPermit(vehicle).yxqs,
            yxqz: latestPermit(vehicle).yxqz,
            jjzzl: latestPermit(vehicle).jjzzl,
            jjzzlmc: latestPermit(vehicle).jjzzlmc,
          }
        : null,
    })),
  };
}

function redactPayload(payload) {
  return {
    ...payload,
    hphm: maskPlate(payload.hphm),
    jszh: maskId(payload.jszh),
  };
}

function parseArgs(argv) {
  const options = {};
  let command;

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (!command && COMMANDS.has(arg)) {
      command = arg;
      continue;
    }
    if (arg === "--help" || arg === "-h") {
      options.help = true;
      continue;
    }
    if (!arg.startsWith("--")) throw new Error(`Unexpected argument: ${arg}`);

    const eqIndex = arg.indexOf("=");
    const rawKey = eqIndex === -1 ? arg.slice(2) : arg.slice(2, eqIndex);
    const inlineValue = eqIndex === -1 ? undefined : arg.slice(eqIndex + 1);
    if (rawKey === "yes") {
      options[rawKey] = true;
      continue;
    }

    const next = inlineValue ?? argv[++index];
    if (next == null || next.startsWith("--")) {
      throw new Error(`Missing value for --${rawKey}`);
    }
    options[rawKey] = next;
  }

  return { command, options };
}

function resolveAuth(options) {
  const explicit = readOption(options, "auth", "JJZ_AUTH");
  if (explicit) return explicit;
  const session = readSession();
  return session?.auth;
}

function saveSession(session) {
  fs.writeFileSync(SESSION_FILE, `${JSON.stringify(session, null, 2)}\n`, { mode: 0o600 });
  try {
    fs.chmodSync(SESSION_FILE, 0o600);
  } catch {
    // Best effort only; Windows and some filesystems may ignore chmod.
  }
}

function readSession() {
  if (!fs.existsSync(SESSION_FILE)) return null;
  return JSON.parse(fs.readFileSync(SESSION_FILE, "utf8"));
}

class CookieJar {
  constructor() {
    this.cookies = new Map();
  }

  store(response) {
    const setCookies = response.headers.getSetCookie?.() || splitSetCookie(response.headers.get("set-cookie"));
    for (const cookie of setCookies) {
      const pair = cookie.split(";", 1)[0];
      const index = pair.indexOf("=");
      if (index > 0) this.cookies.set(pair.slice(0, index), pair.slice(index + 1));
    }
  }

  header() {
    return [...this.cookies.entries()].map(([key, value]) => `${key}=${value}`).join("; ");
  }
}

function splitSetCookie(value) {
  if (!value) return [];
  return value.split(/,(?=[^;,]+=)/g);
}

async function ask(prompt) {
  const rl = readline.createInterface({ input, output });
  try {
    return await new Promise((resolve) => rl.question(prompt, resolve));
  } finally {
    rl.close();
  }
}

async function askHidden(prompt) {
  const rl = readline.createInterface({ input, output, terminal: true });
  const originalWrite = rl._writeToOutput;
  rl._writeToOutput = function writeToOutput(stringToWrite) {
    if (rl.stdoutMuted) {
      rl.output.write(stringToWrite.replace(/./g, "*"));
    } else {
      originalWrite.call(rl, stringToWrite);
    }
  };
  rl.stdoutMuted = true;
  try {
    return await new Promise((resolve) => rl.question(prompt, resolve));
  } finally {
    rl.stdoutMuted = false;
    output.write("\n");
    rl.close();
  }
}

function extractTokenFromUrl(value) {
  if (!value) return null;
  try {
    const parsed = new URL(value, "https://ssp.jtgl.beijing.gov.cn");
    return parsed.searchParams.get("token");
  } catch {
    return null;
  }
}

function extractTokenFromText(value) {
  if (!value) return null;
  const match = /[?&]token=([A-Za-z0-9._:-]+)/.exec(value) || /token["']?\s*[:=]\s*["']([A-Za-z0-9._:-]+)["']/.exec(value);
  return match?.[1] || null;
}

function isExpiringWithin(dateText, options) {
  if (!dateText) return true;
  const renewDays = Number(readOption(options, "renew-days", "JJZ_RENEW_DAYS", "1"));
  const end = new Date(`${dateText}T23:59:59+08:00`).getTime();
  if (Number.isNaN(end)) return true;
  const diffDays = (end - Date.now()) / 86400000;
  return diffDays <= renewDays;
}

function loadDotEnv() {
  const file = path.resolve(".env");
  if (!fs.existsSync(file)) return;

  for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const match = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(trimmed);
    if (!match) continue;
    const [, key, rawValue] = match;
    if (process.env[key] != null) continue;
    process.env[key] = rawValue.replace(/^['"]|['"]$/g, "");
  }
}

function readOption(options, key, envName, fallback) {
  if (options[key] != null) return options[key];
  if (envName && process.env[envName] != null && process.env[envName] !== "") return process.env[envName];
  return fallback;
}

function readJsonOption(options, key, envName, fallback) {
  const value = readOption(options, key, envName);
  if (value == null) return fallback;
  if (Array.isArray(value) || typeof value === "object") return value;
  return JSON.parse(value);
}

function normalizeBaseUrl(baseUrl) {
  const normalized = baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`;
  return normalized.replace(/\/pro\/?$/, "/pro/");
}

function maskPhone(value = "") {
  if (value.length < 7) return value;
  return `${value.slice(0, 3)}****${value.slice(-4)}`;
}

function maskPlate(value = "") {
  if (value.length <= 2) return value;
  return `${value.slice(0, 1)}***${value.slice(-1)}`;
}

function maskId(value = "") {
  if (value.length <= 6) return value;
  return `${value.slice(0, 3)}***${value.slice(-2)}`;
}

function printJson(value) {
  console.log(JSON.stringify(value, null, 2));
}

function printHelp() {
  console.log(`Usage:
  jjz state [options]
  jjz apply [options] [--yes]
  jjz auto [options] [--yes]
  jjz login --mobile <phone>
  jjz token
  jjz logout

Required:
  --auth <token>        Authorization header, JJZ_AUTH, or saved session

Common options:
  --mobile <phone>     Beijing login mobile, or BJT_MOBILE
  --password <pwd>     Beijing login password, or BJT_PASSWORD
  --captcha <code>     Captcha text after opening the printed data URL
  --base-url <url>     API base URL, or JJZ_BASE_URL
  --hphm <plate>       Plate number, or JJZ_HPHM
  --hpzl <code>        Plate type, default 02
  --jjzzl <code>       Permit type, default 02
  --date <YYYY-MM-DD>  Entry date
  --renew-days <n>     Auto-renew when valid permit expires within n days, default 1
  --payload <file>     JSON file merged into insertApplyRecord payload
  --yes                Submit insertApplyRecord. Without it, apply is a dry run.
`);
}

main().catch((error) => {
  console.error(`Error: ${error.message}`);
  if (process.env.DEBUG) console.error(error);
  process.exit(1);
});
