/*
 * Execute on your own computer (Node >= 22), not in ChatGPT or a web IDE.
 * Reads a Google OAuth Desktop client JSON; writes a new private JSON outside the repository.
 * No email is sent, and nothing is deployed. The authorization is for the fixed account only.
 */
import http from "node:http";
import { randomBytes, createHash } from "node:crypto";
import { readFile, writeFile, chmod } from "node:fs/promises";
import { resolve, relative, isAbsolute, sep } from "node:path";

const expected = "baletisauvage@gmail.com";
const [clientPath, outputPath] = process.argv.slice(2);
if (!clientPath || !outputPath) {
  console.error("Usage : node scripts/authorize-gmail.mjs CHEMIN_CLIENT_JSON CHEMIN_PRIVE_SECRETS_JSON");
  process.exit(1);
}
const output = resolve(outputPath);
const rel = relative(process.cwd(), output);
if (rel === "" || (!(rel === ".." || rel.startsWith(".." + sep)) && !isAbsolute(rel))) {
  console.error("Choisis un fichier de sortie extérieur au dossier du projet.");
  process.exit(1);
}
const client = JSON.parse(await readFile(resolve(clientPath), "utf8")).installed;
if (!client?.client_id || !client?.client_secret) {
  console.error("Un client OAuth Google de type « Application de bureau » est requis.");
  process.exit(1);
}

const scopes = ["openid", "email", "https://www.googleapis.com/auth/gmail.send"];
const verifier = randomBytes(48).toString("base64url");
const challenge = createHash("sha256").update(verifier).digest("base64url");
const state = randomBytes(32).toString("base64url");
let accepted = false;
let resolveCode, rejectCode;
const codePromise = new Promise((resolve, reject) => {
  resolveCode = resolve; rejectCode = reject;
});
const server = http.createServer((req, res) => {
  const request = new URL(req.url, "http://127.0.0.1");
  res.setHeader("Content-Type", "text/plain; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Referrer-Policy", "no-referrer");
  if (request.pathname !== "/oauth2/callback" || request.searchParams.get("state") !== state || accepted) {
    res.writeHead(400); res.end("Retour OAuth non valide."); return;
  }
  accepted = true;
  const code = request.searchParams.get("code");
  if (request.searchParams.has("error") || !code) {
    res.writeHead(400); res.end("Autorisation annulée.");
    rejectCode(Error("Autorisation annulée."));
    return;
  }
  res.end("Autorisation reçue. Reviens dans le terminal pour vérifier le compte. Tu peux fermer cet onglet.");
  resolveCode(code);
});
await new Promise((resolve, reject) => {
  server.once("error", reject);
  server.listen(0, "127.0.0.1", resolve);
});
const redirect = "http://127.0.0.1:" + server.address().port + "/oauth2/callback";
const authorization = new URL("https://accounts.google.com/o/oauth2/v2/auth");
authorization.search = new URLSearchParams({
  client_id: client.client_id,
  redirect_uri: redirect,
  response_type: "code",
  scope: scopes.join(" "),
  access_type: "offline",
  prompt: "consent select_account",
  login_hint: expected,
  state,
  code_challenge: challenge,
  code_challenge_method: "S256",
});
console.log("Ouvre ce lien dans ton navigateur, puis sélectionne uniquement " + expected + ":\n" + authorization.href);
const timeout = setTimeout(() => rejectCode(Error("Délai d’autorisation dépassé.")), 300000);
try {
  const code = await codePromise;
  const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(25000),
    body: new URLSearchParams({
      code, client_id: client.client_id, client_secret: client.client_secret,
      redirect_uri: redirect, code_verifier: verifier, grant_type: "authorization_code",
    }),
  });
  if (!tokenRes.ok) throw Error("Échange OAuth refusé.");
  const tokens = await tokenRes.json();
  if (!tokens.access_token || !tokens.refresh_token || String(tokens.token_type).toLowerCase() !== "bearer")
    throw Error("Google n’a pas fourni l’autorisation permanente attendue.");
  if (!String(tokens.scope || "").split(/\s+/).includes("https://www.googleapis.com/auth/gmail.send"))
    throw Error("Autorisation Gmail d’envoi manquante.");
  const identityRes = await fetch("https://openidconnect.googleapis.com/v1/userinfo", {
    headers: { Authorization: "Bearer " + tokens.access_token },
    redirect: "error", signal: AbortSignal.timeout(25000),
  });
  if (!identityRes.ok) throw Error("Identité Google inaccessible.");
  const identity = await identityRes.json();
  if (identity?.email !== expected || identity.email_verified !== true || !identity.sub)
    throw Error("Mauvais compte : aucun secret n’a été enregistré.");
  const secrets = {
    GMAIL_CLIENT_ID: client.client_id,
    GMAIL_CLIENT_SECRET: client.client_secret,
    GMAIL_REFRESH_TOKEN: tokens.refresh_token,
    GMAIL_ACCOUNT_SUB: identity.sub,
  };
  await writeFile(output, JSON.stringify(secrets, null, 2) + "\n", { mode: 0o600, flag: "wx" });
  if (process.platform !== "win32") await chmod(output, 0o600);
  console.log("Compte Balèti vérifié. Fichier privé créé dans : " + output);
  console.log("Ne partage jamais le fichier, n’en publie pas le contenu et ne l’ajoute pas à GitHub.");
} catch (error) {
  console.error(error.message || "Autorisation impossible.");
  process.exitCode = 1;
} finally {
  clearTimeout(timeout);
  server.close();
}
