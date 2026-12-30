
      window.baletiConfirm = function (message) {
        if (!window.HTMLDialogElement || !HTMLDialogElement.prototype.showModal)
          return Promise.resolve(window.confirm(message));
        return new Promise((resolve) => {
          if (document.querySelector(".ba-confirm[open]")) {
            resolve(false);
            return;
          }
          const d = document.createElement("dialog");
          d.className = "ba-dialog ba-confirm";
          d.setAttribute("aria-labelledby", "ba-confirm-title");
          d.innerHTML =
            '<h2 id="ba-confirm-title">Confirmation</h2><p></p><form method="dialog" class="ba-actions"><button value="no" autofocus>Annuler</button><button value="yes">Confirmer</button></form>';
          d.querySelector("p").textContent = message;
          const yes = d.querySelector("[value=yes]");
          yes.textContent = /supprimer/i.test(message)
            ? "Supprimer"
            : /masquer/i.test(message)
              ? "Masquer"
              : /refuser/i.test(message)
                ? "Refuser"
                : "Confirmer";
          const previous = document.activeElement;
          d.addEventListener(
            "close",
            () => {
              const ok = d.returnValue === "yes";
              d.remove();
              previous?.focus();
              resolve(ok);
            },
            { once: true },
          );
          document.body.append(d);
          d.showModal();
        });
      };
window.baletiApi = async function (url, options = {}, policy = {}) {
  const r = await fetch(url, { credentials: "include", ...options });
  let j;
  if (policy.nativeJson) j = await r.json();
  else {
    const t = await r.text();
    try { j = JSON.parse(t); }
    catch { throw Error("Réponse Worker invalide"); }
  }
  if (policy.redirect401 && r.status === 401) {
    location.href = "admin.html";
    throw Error("Connexion administrateur nécessaire.");
  }
  if (!r.ok || (policy.checkOk === "false" && j.ok === false) ||
      (policy.checkOk === "truthy" && !j.ok))
    throw Error(j.error || (policy.detail && j.detail) || policy.fallback || "HTTP " + r.status);
  return j;
};

// Helpers partagés par les pages d’administration.
window.baletiEscape = function (s) {
  return String(s ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;",
      })[c],
  );
};

window.baletiChronoAdmin = function (items, key) {
  return [...items].sort((a, b) => {
    const when = (o) =>
      String(
        o[key] || o.date_media || o.ajouteLe || o.published_at || "",
      ).trim();
    const norm = (o) => {
      const raw = when(o).replace(" ", "T");
      return /^\\d{4}-\\d{2}-\\d{2}$/.test(raw) ? raw + "T00:00:00" : raw;
    };
    return norm(b).localeCompare(norm(a));
  });
};

window.baletiDownloadPublished = async function (api, item, button) {
  const old = button.textContent;
  button.disabled = true;
  button.textContent = "Téléchargement…";
  try {
    const url =
      api + "/api/published/admin/file?id=" + encodeURIComponent(item.id);
    const response = await fetch(url, { credentials: "include", cache: "no-store" });
    if (!response.ok)
      throw Error("Fichier indisponible (" + response.status + ")");
    const blob = await response.blob();
    const objectUrl = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = objectUrl;
    a.download = (item.original_name || "piece-jointe").replace(
      /[\\/]/g,
      "_",
    );
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(objectUrl), 60000);
  } catch (err) {
    alert("Téléchargement impossible : " + err.message);
  } finally {
    button.disabled = false;
    button.textContent = old;
  }
};
