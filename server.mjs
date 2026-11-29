import { Resolver } from "node:dns/promises";
import { readFile } from "node:fs/promises";
import http from "node:http";
import https from "node:https";
import { isIP } from "node:net";
import ipaddr from "ipaddr.js";

const dashboardOrigin = "https://dast-project-team.github.io";
const dashboard = await readFile(new URL("./index.html", import.meta.url));
const headerNames = [
  "strict-transport-security",
  "content-security-policy",
  "x-content-type-options",
  "referrer-policy",
];
const globalV6 = ipaddr.parse("2000::");
const extraSpecialV4 = ["192.0.0.0/24", "192.88.99.0/24", "198.18.0.0/15"].map(ipaddr.parseCIDR);
const extraSpecialV6 = ["2001::/23", "2001:db8::/32", "2002::/16", "3fff::/20"].map(ipaddr.parseCIDR);
const redirectStatuses = new Set([301, 302, 303, 307, 308]);
const hostPattern = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const specialNames = /\.(?:alt|arpa|example|home|internal|invalid|lan|local|localhost|onion|test)$/;
const requestsPerMinute = [];
let active = 0;

function parseTarget(value) {
  if (!value || value.length > 2048) return null;
  try {
    const target = new URL(value);
    const host = target.hostname;
    if (target.protocol !== "https:" || target.username || target.password ||
        target.port || isIP(host) || host.length > 253 || !hostPattern.test(host) ||
        specialNames.test(host)) return null;
    target.search = "";
    target.hash = "";
    return target;
  } catch {
    return null;
  }
}

function isPublic(address) {
  const ip = ipaddr.parse(address);
  if (ip.range() !== "unicast") return false;
  if (ip.kind() === "ipv4") return !extraSpecialV4.some(range => ip.match(range));
  return ip.match(globalV6, 3) && !extraSpecialV6.some(range => ip.match(range));
}

async function resolvePublic(hostname) {
  const resolver = new Resolver({ timeout: 1500, tries: 1 });
  const timeout = setTimeout(() => resolver.cancel(), 2400);
  try {
    const resolved = await Promise.allSettled([resolver.resolve4(hostname), resolver.resolve6(hostname)]);
    const addresses = [];
    for (const result of resolved) {
      if (result.status === "fulfilled") {
        addresses.push(...result.value);
      } else if (!["ENODATA", "ENOTFOUND"].includes(result.reason.code)) {
        throw new Error("The server could not verify this site's DNS records.");
      }
    }
    if (!addresses.length) throw new Error("The website hostname did not resolve.");
    if (!addresses.every(isPublic)) {
      throw new Error("This hostname does not resolve exclusively to public addresses.");
    }
    return addresses[0];
  } finally {
    clearTimeout(timeout);
  }
}

function readHead(target, address) {
  return new Promise((resolve, reject) => {
    const family = isIP(address);
    const request = https.request({
      hostname: target.hostname,
      servername: target.hostname,
      port: 443,
      path: target.pathname,
      method: "HEAD",
      rejectUnauthorized: true,
      autoSelectFamily: false,
      agent: false,
      maxHeaderSize: 16384,
      headers: { "User-Agent": "DAST-Project-Header-Check/1.0" },
      lookup(_hostname, _options, callback) {
        callback(null, address, family);
      },
    }, response => {
      response.resume();
      resolve({ status: response.statusCode, headers: response.headers });
    });
    const timer = setTimeout(() => {
      request.destroy(new Error("The site took too long to respond."));
    }, 5500);
    request.once("close", () => clearTimeout(timer));
    request.once("error", reject);
    request.end();
  });
}

function headerResult(target, response) {
  const { status, headers } = response;
  let reason = null;
  if (redirectStatuses.has(status)) {
    reason = "This URL redirects. Paste the final HTTPS address shown in your browser.";
  } else if (status === 401 || status === 403) {
    reason = "The site restricted access to this request.";
  } else if (status === 405 || status === 501) {
    reason = "The site does not support this type of header-only request.";
  } else if (status === 429) {
    reason = "The destination rate-limited the request. Try again later.";
  } else if (status < 200 || status >= 300) {
    reason = "This response was unsuccessful. Try a public page that opens successfully.";
  }
  return {
    target: target.href,
    status,
    reason,
    headers: reason ? null : Object.fromEntries(headerNames.map(name => {
      const value = headers[name];
      return [name, Array.isArray(value) ? value.join(", ") : value ?? ""];
    })),
  };
}

function send(response, code, type, body, extra = {}) {
  response.writeHead(code, { "Content-Type": type, "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer", ...extra });
  response.end(body);
}

const server = http.createServer({ requestTimeout: 10000, headersTimeout: 5000, maxHeaderSize: 8192 },
  async (request, response) => {
    const cors = { Vary: "Origin" };
    if (request.headers.origin === dashboardOrigin) cors["Access-Control-Allow-Origin"] = dashboardOrigin;
    const json = (code, data) => send(response, code, "application/json; charset=utf-8", JSON.stringify(data), cors);
    if (request.method !== "GET" || !request.url?.startsWith("/") || request.url.length > 6500) {
      return json(400, { error: "Invalid request." });
    }
    const url = new URL(request.url, "http://localhost");
    if (url.pathname === "/health") return json(200, { ok: true });
    if (url.pathname === "/" || url.pathname === "/index.html") {
      return send(response, 200, "text/html; charset=utf-8", dashboard);
    }
    if (url.pathname !== "/api/check") return json(404, { error: "Page not found." });

    const target = parseTarget(url.searchParams.get("url"));
    if (!target) {
      return json(400, { error: "Enter a public HTTPS website address using its standard port, without login details." });
    }
    const now = Date.now();
    while (requestsPerMinute.length && requestsPerMinute[0] <= now - 60000) requestsPerMinute.shift();
    if (active >= 3 || requestsPerMinute.length >= 15) {
      return json(429, { error: "The assessment service is busy. Try again in a minute." });
    }
    requestsPerMinute.push(now);
    active++;
    try {
      const address = await resolvePublic(target.hostname);
      let result;
      try {
        result = await readHead(target, address);
      } catch {
        return json(502, { error: "The backend could not complete an HTTPS request. The site may be unreachable, block the request, or have a certificate problem." });
      }
      return json(200, headerResult(target, result));
    } catch (error) {
      return json(422, { error: error.message });
    } finally {
      active--;
    }
  });

server.listen(Number(process.env.PORT || 3000), "0.0.0.0");
