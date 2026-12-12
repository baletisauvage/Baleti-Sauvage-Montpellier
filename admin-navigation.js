
      (() => {
        const nav = document.querySelector(".ba-bottom"),
          d = document.querySelector(".ba-more"),
          admin = document.getElementById("admin");
        function sync() {
          const visible = !admin || !admin.classList.contains("hidden");
          nav.hidden = !visible;
          document.body.classList.toggle("ba-nav-ready", visible);
        }
        if (admin)
          new MutationObserver(sync).observe(admin, {
            attributes: true,
            attributeFilter: ["class"],
          });
        sync();
        nav.querySelector("button").onclick = () => {
          if (d.showModal) d.showModal();
          else location.href = "admin.html";
        };
        if (location.hash === "#storagePanel") {
          const t = document.getElementById("storageToggle");
          if (t && t.getAttribute("aria-expanded") === "false") t.click();
        }
      })();