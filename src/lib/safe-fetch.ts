import "server-only";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { isPrivateAddress } from "./recipe-import";

export class FetchRefused extends Error {}

const UA = "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36";

async function assertPublic(url: URL) {
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new FetchRefused("Only web links (http or https) can be read.");
  if (url.username || url.password) throw new FetchRefused("Links with a username or password can't be read.");
  if (url.port && url.port !== "80" && url.port !== "443") throw new FetchRefused("That link uses an unusual port.");
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const addrs = isIP(host) ? [{ address: host }] : await lookup(host, { all: true }).catch(() => []);
  if (!addrs.length) throw new FetchRefused("Couldn't find that website.");
  if (addrs.some((a) => isPrivateAddress(a.address))) throw new FetchRefused("That link points to a private address.");
}

/**
 * GET a public web page as text. Every hop (including redirects, followed by hand) must
 * resolve to a public address, so a shared link can't make the server reach anything internal.
 * Limits: 10 s, 3 MB, 4 redirects, text/HTML/JSON only.
 */
export async function fetchPublicText(input: string, opts: { accept?: string } = {}): Promise<{ url: string; text: string; contentType: string }> {
  let url = new URL(input);
  const signal = AbortSignal.timeout(10_000);
  for (let hop = 0; hop < 5; hop++) {
    await assertPublic(url);
    const res = await fetch(url, {
      redirect: "manual",
      signal,
      headers: { "user-agent": UA, accept: opts.accept ?? "text/html,application/xhtml+xml;q=0.9,*/*;q=0.5", "accept-language": "en-GB,en;q=0.8" },
    });
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get("location");
      if (!loc) throw new FetchRefused("The website redirected nowhere.");
      url = new URL(loc, url);
      continue;
    }
    if (!res.ok) throw new FetchRefused(res.status === 403 || res.status === 429 ? "That website blocks automated reading." : `That website returned an error (${res.status}).`);
    const contentType = res.headers.get("content-type") ?? "";
    if (contentType && !/text\/|json|xml/i.test(contentType)) throw new FetchRefused("That link isn't a web page.");
    const reader = res.body?.getReader();
    if (!reader) return { url: url.href, text: "", contentType };
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 3_000_000) {
        await reader.cancel();
        break;
      }
      chunks.push(value);
    }
    const buf = new Uint8Array(size > 3_000_000 ? 3_000_000 : size);
    let at = 0;
    for (const c of chunks) {
      buf.set(c.subarray(0, Math.max(0, buf.length - at)), at);
      at += c.byteLength;
    }
    return { url: url.href, text: new TextDecoder("utf-8").decode(buf), contentType };
  }
  throw new FetchRefused("Too many redirects.");
}
