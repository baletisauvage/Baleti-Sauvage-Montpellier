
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