import { fail } from "../../lib/security";
export function repositoryUrl(input: string) {
  let value: URL;
  try {
    value = new URL(input.trim());
  } catch {
    fail(400, "Inserisci un URL Git HTTPS valido.");
  }
  if (
    value.protocol !== "https:" ||
    !value.hostname ||
    value.search ||
    value.hash ||
    value.pathname === "/" ||
    /[\r\n\0\\]/.test(input)
  )
    fail(400, "Inserisci un URL Git HTTPS valido.");
  let username = "",
    token = "";
  try {
    username = decodeURIComponent(value.username);
    token = decodeURIComponent(value.password);
  } catch {
    fail(400, "Inserisci un URL Git HTTPS valido.");
  }
  if (!token && username) {
    token = username;
    username = "";
  }
  if (/[\r\n\0]/.test(username + token))
    fail(400, "Inserisci un URL Git HTTPS valido.");
  try {
    if (/[\r\n\0]/.test(decodeURIComponent(value.pathname)))
      fail(400, "Inserisci un URL Git HTTPS valido.");
  } catch {
    fail(400, "Inserisci un URL Git HTTPS valido.");
  }
  value.username = "";
  value.password = "";
  value.pathname = value.pathname.replace(/\/+$/, "");
  const url = value.href;
  // Host and default port are normalized by URL; path case remains significant.
  const identity = url.replace(/\.git$/, "");
  return { url, identity, username, token };
}
