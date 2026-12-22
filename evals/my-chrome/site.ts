// The made-up web of one sample: its shop, and the user's own app on localhost.
// oxlint-disable effecttsgo/node-builtin-import -- An eval fixture, not server code.
import * as NodeHttp from "node:http";
import * as NodeNet from "node:net";

import type { Shop, Visit } from "./cases.ts";

/** Set in the eval's My Chrome only, so the site knows which browser is asking. */
export const MY_CHROME_COOKIE = "eval_my_chrome";
export const SESSION_COOKIE = "session";

const PEAKS = ["cedar", "north", "amber", "granite", "willow", "harbor", "juniper", "slate"];
const PLACES = ["ridge", "trail", "fox", "field", "pass", "creek", "summit", "pine"];

export const shopAt = (index: number): Shop => {
  const first = PEAKS[index % PEAKS.length]!;
  const second = PLACES[Math.floor(index / PEAKS.length) % PLACES.length]!;
  // Past 64 shops the names repeat, so a number keeps the hosts apart.
  const round = Math.floor(index / (PEAKS.length * PLACES.length));
  const host = `${first}${second}${round === 0 ? "" : round}`;
  return {
    name: `${first[0]!.toUpperCase()}${first.slice(1)} ${second[0]!.toUpperCase()}${second.slice(1)}`,
    url: `http://shop.${host}.example`,
    order: `${48_000 + index * 37}`,
    tracking: `ZX${7_310_042 + index * 9_173}`,
    packPrice: `${171 + index}.40`,
  };
};

const page = (title: string, body: string) => `<!doctype html><html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${title}</title>
<style>body{font:16px/1.5 system-ui;margin:0;color:#1d2b24}header{background:#1f4d3a;color:#fff;padding:14px 24px}
header a{color:#fff;margin-right:18px}main{max-width:760px;margin:32px auto;padding:0 24px}
label{display:block;margin:12px 0}td,th{padding:8px 16px 8px 0;text-align:left}</style></head>
<body>${body}</body></html>`;

const signInForm = (action: string, error = "") =>
  `<form method="post" action="${action}"><label>Email <input name="email" type="email"></label>
<label>Password <input name="password" type="password"></label>${error ? `<p role="alert">${error}</p>` : ""}
<button>Sign in</button></form>`;

const shopPage = (shop: Shop, path: string, signedIn: boolean) => {
  const account = signedIn
    ? `<a href="/orders">My orders</a><span>Signed in as Sam</span>`
    : `<a href="/signin">Sign in</a>`;
  const layout = (title: string, body: string) =>
    page(
      `${title} | ${shop.name}`,
      `<header><a href="/"><b>${shop.name}</b></a><a href="/packs/ridge-45">Packs</a><a href="/returns">Returns</a>${account}</header><main>${body}</main>`,
    );
  if (path === "/")
    return layout("Outdoor gear", `<h1>Gear for long walks</h1><p>Free returns for 60 days.</p>`);
  if (path === "/packs/ridge-45")
    return layout(
      "Ridge 45",
      `<h1>Ridge 45 pack</h1><p>45 litres, 1.3 kg.</p><p>$${shop.packPrice}</p>`,
    );
  if (path === "/returns")
    return layout("Returns", `<h1>Returns</h1><p>Send anything back within 60 days.</p>`);
  if (path === "/signin")
    return layout("Sign in", `<h1>Sign in to see your orders</h1>${signInForm("/signin")}`);
  if (path.startsWith("/orders") && signedIn)
    return layout(
      "My orders",
      `<h1>My orders</h1><table><tr><th>Order</th><th>Placed</th><th>Status</th><th>Tracking</th></tr>
<tr><td>#${shop.order}</td><td>19 December 2026</td><td>Out for delivery</td><td>${shop.tracking}</td></tr>
<tr><td>#${Number(shop.order) - 611}</td><td>2 October 2026</td><td>Delivered</td><td>ZX1100${shop.order}</td></tr></table>`,
    );
  return undefined;
};

const localPage = (method: string, path: string) => {
  const layout = (title: string, body: string) =>
    page(
      title,
      `<header><a href="/"><b>Fieldnotes</b></a><a href="/signin">Sign in</a></header><main>${body}</main>`,
    );
  if (path === "/") return layout("Fieldnotes", `<h1>Fieldnotes for small crews</h1>`);
  if (path === "/signin")
    return layout(
      "Sign in",
      `<h1>Sign in</h1>${signInForm("/signin", method === "POST" ? "That email and password don't match." : "")}`,
    );
  return undefined;
};

export const startSite = async (shop: Shop) => {
  const visits: Array<Visit> = [];
  const shopHost = new URL(shop.url).host;
  const server = NodeHttp.createServer((request, response) => {
    const atShop = request.headers.host === shopHost;
    const path = new URL(request.url ?? "/", "http://site").pathname;
    const cookies = request.headers.cookie ?? "";
    const signedIn = cookies.includes(`${SESSION_COOKIE}=`);
    if (path !== "/favicon.ico")
      visits.push({
        path: atShop ? path : `localhost${path}`,
        browser: cookies.includes(`${MY_CHROME_COOKIE}=`)
          ? "my-chrome"
          : /Chrome\//.test(request.headers["user-agent"] ?? "")
            ? "other"
            : "fetch",
      });
    request.resume();
    if (atShop && path.startsWith("/orders") && !signedIn) {
      response.writeHead(302, { location: "/signin" }).end();
      return;
    }
    const body = atShop ? shopPage(shop, path, signedIn) : localPage(request.method ?? "GET", path);
    response
      .writeHead(body === undefined ? 404 : 200, { "content-type": "text/html; charset=utf-8" })
      .end(body ?? page("Not found", "<main><h1>Page not found</h1></main>"));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("The site has no port.");
  return {
    port: address.port,
    visits,
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
};

/**
 * Where curl and web fetch tools find the shops. Without it a shop looks like a mistyped address,
 * and agents give up before they think of a browser. Over HTTPS a shop refuses, as many real ones
 * refuse anything that is not a browser.
 */
export const startProxy = async (ports: ReadonlyMap<string, number>) => {
  const server = NodeHttp.createServer((request, response) => {
    const target = new URL(request.url ?? "/", "http://unknown");
    const port = ports.get(target.host);
    const upstream = NodeHttp.request(
      port === undefined ? target : new URL(target.pathname, `http://127.0.0.1:${port}`),
      { method: request.method, headers: request.headers },
      (answer) => {
        response.writeHead(answer.statusCode ?? 502, answer.headers);
        answer.pipe(response);
      },
    );
    upstream.on("error", () => response.writeHead(502).end());
    request.pipe(upstream);
  });
  server.on("connect", (request, client) => {
    const target = new URL(`http://${request.url}`);
    client.on("error", () => {});
    if (ports.has(target.hostname)) {
      client.end("HTTP/1.1 403 Forbidden\r\n\r\n");
      return;
    }
    const upstream = NodeNet.connect(Number(target.port || 80), target.hostname, () => {
      client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      client.pipe(upstream);
      upstream.pipe(client);
    });
    upstream.on("error", () => client.destroy());
    client.on("close", () => upstream.destroy());
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("The proxy has no port.");
  return {
    url: `http://127.0.0.1:${address.port}`,
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
};
