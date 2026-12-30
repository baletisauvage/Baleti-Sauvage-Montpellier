(() => {
  "use strict";

  window.baletiReplyCoords = function (v) {
    const raw = String(v || "").trim(),
      email =
        /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(raw) && raw.length <= 254
          ? raw.toLowerCase()
          : "",
      p = raw.replace(/[\s.()-]/g, "").replace(/^00/, "+"),
      phone = /^0[1-9]\d{8}$/.test(p)
        ? "+33" + p.slice(1)
        : /^\+33[1-9]\d{8}$|^\+(?!33)[1-9]\d{7,14}$/.test(p)
          ? p
          : "";
    return {
      email,
      phone,
      local: phone.startsWith("+33") ? "0" + phone.slice(3) : "",
    };
  };

  window.baletiReplyBox = function (name, email, phone, extra = "") {
    if (!email && !phone && !extra) return "";
    return (
      '<section class="reply-panel"><h4>Correspondance</h4>' +
      extra +
      (email || phone
        ? '<label>Votre réponse<textarea aria-label="Votre réponse">' +
          window.baletiEscape(
            "Bonjour" +
              (name ? " " + name : "") +
              ",\n\n\nBalèti Sauvage Montpellier",
          ) +
          '</textarea></label>' +
          (email
            ? '<label>Pièces jointes Gmail (facultatif, 50 Mio au total ; lien privé au-delà de 20 Mio)<input type="file" multiple data-gmail-attachments aria-label="Pièces jointes Gmail" /></label>'
            : "") +
          '<div class="actions">' +
          (email
            ? '<button type="button" class="gmail" data-channel="gmail" data-to="' +
              window.baletiEscape(email) +
              '">✉ Envoyer Gmail</button>'
            : "") +
          (phone
            ? '<button type="button" class="sms" data-channel="sms" data-to="' +
              window.baletiEscape(phone) +
              '">SMS</button><button type="button" class="whatsapp" data-channel="whatsapp" data-to="' +
              window.baletiEscape(phone) +
              '">WhatsApp</button>'
            : "") +
          '</div>' +
          (email
            ? '<small>Expéditeur : baletisauvage@gmail.com uniquement.</small><small data-gmail-status role="status" aria-live="polite"></small>'
            : '') +
          (phone
            ? '<small>WhatsApp : ajouter les pièces jointes dans WhatsApp ; MMS/RCS selon le téléphone.</small>'
            : '')
        : "") +
      "</section>"
    );
  };

  window.baletiWireReplies = function (api, root = document) {
    root.querySelectorAll("[data-channel]").forEach(
      (b) =>
        (b.onclick = async () => {
          const t = b
              .closest(".reply-panel")
              .querySelector("textarea").value,
            to = b.dataset.to,
            c = b.dataset.channel,
            e = encodeURIComponent;
          if (c === "gmail") {
            if (typeof window.baletiSendGmail === "function")
              await window.baletiSendGmail(b, api);
            else
              b.closest(".reply-panel").querySelector("[data-gmail-status]").textContent =
                "Envoi Gmail indisponible. Recharge la page.";
          }
          else if (c === "whatsapp")
            window.open(
              "https://wa.me/" + to.replace(/\D/g, "") + "?text=" + e(t),
              "_blank",
              "noopener,noreferrer",
            );
          else
            location.href =
              "sms:" +
              to +
              (/iPad|iPhone|iPod/.test(navigator.userAgent) ? "&" : "?") +
              "body=" +
              e(t);
        }),
    );
  };

  const SENDER = "baletisauvage@gmail.com";
  const DIRECT_MAX = 20 * 1024 * 1024;
  const TOTAL_MAX = 50 * 1024 * 1024;
  let busy = false;

  async function checkedFetch(url, options) {
    const response = await fetch(url, {credentials:"include",cache:"no-store",redirect:"error",...options});
    const result = await response.json();
    if (!response.ok || result?.ok !== true) throw Error(
      typeof result?.error === "string" ? result.error : "Préparation non confirmée."
    );
    return result;
  }

  window.baletiSendGmail = async (button, api) => {
    const panel = button.closest(".reply-panel");
    const status = panel?.querySelector("[data-gmail-status]");
    const input = panel?.querySelector("[data-gmail-attachments]");
    const textarea = panel?.querySelector("textarea");
    if (!status || !input || !textarea || busy) return;
    const to = button.dataset.to;
    const body = textarea.value;
    const files = Array.from(input.files || []);
    const total = files.reduce((sum,file)=>sum+file.size,0);
    const linked = total > DIRECT_MAX;
    if (!body.trim() || body.length > 30000) {
      status.textContent = "Écris une réponse (30 000 caractères maximum).";
      return;
    }
    if (files.length > 5 || files.some(file => !file.size) || total > TOTAL_MAX) {
      status.textContent = "Maximum 5 pièces jointes non vides et 50 Mio au total.";
      return;
    }
    busy = true;
    button.disabled = true;
    textarea.disabled = true;
    input.disabled = true;
    const originalLabel = button.textContent;
    let attempted = false;
    try {
      const confirmed = await window.baletiConfirm(
        "Envoyer depuis " + SENDER + " à " + to +
        (files.length ? " (" + files.length + " pièce(s) jointe(s))" : "") +
        (linked ? " ? Les fichiers seront accessibles à toute personne possédant le lien pendant 7 jours." : " ?")
      );
      if (!confirmed) { status.textContent = "Envoi annulé."; return; }
      button.textContent = "Envoi…";
      const form = new FormData();
      form.append("to", to);
      form.append("body", body);
      if (linked) {
        status.textContent = "Préparation des fichiers volumineux…";
        // Per-file checksum computed on the device; files are then streamed
        // one at a time rather than bundled into a 50 MiB Worker multipart.
        const metadata = [];
        for (const file of files) {
          const checksum = await crypto.subtle.digest("SHA-1", await file.arrayBuffer());
          const sha1 = [...new Uint8Array(checksum)].map(v=>v.toString(16).padStart(2,"0")).join("");
          metadata.push({name:file.name,size:file.size,sha1});
        }
        const prepared = await checkedFetch(api+"/api/admin/gmail/prepare",{
          method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({files:metadata})
        });
        if (typeof prepared.batch !== "string" || prepared.files?.length !== files.length ||
            prepared.files.some(f=>typeof f.id !== "string")) throw Error("Préparation B2 invalide.");
        for (let i=0;i<files.length;i++) {
          status.textContent = "Transfert privé "+(i+1)+"/"+files.length+"…";
          const params = new URLSearchParams({batch:prepared.batch,file:prepared.files[i].id});
          await checkedFetch(api+"/api/admin/gmail/upload?"+params.toString(),{
            method:"POST",headers:{"Content-Type":"application/octet-stream"},body:files[i]
          });
        }
        form.append("batch",prepared.batch);
      } else {
        files.forEach(file=>form.append("attachments",file));
      }
      status.textContent = "Vérification du compte Balèti et envoi en cours…";
      attempted = true;
      const response = await fetch(api + "/api/admin/gmail/send", {
        method:"POST",credentials:"include",body:form,cache:"no-store",redirect:"error"
      });
      const result = await response.json();
      if (!response.ok || result?.ok !== true ||
          result.sender !== SENDER || typeof result.messageId !== "string" || !result.messageId) {
        status.textContent = result?.ok === false && typeof result.error === "string"
          ? result.error
          : "Envoi non confirmé. Vérifie les messages envoyés avant de réessayer.";
        return;
      }
      status.textContent = "✓ Mail envoyé depuis " + SENDER + "." +
        (linked ? " Liens privés valables 7 jours." : "");
      input.value = "";
    } catch (error) {
      status.textContent = attempted
        ? "Envoi non confirmé. Vérifie les messages envoyés avant de réessayer."
        : (error?.message || "Préparation impossible.") + " Aucun mail n’a été envoyé.";
    } finally {
      button.disabled = false;
      textarea.disabled = false;
      input.disabled = false;
      button.textContent = originalLabel;
      busy = false;
    }
  };
})();
