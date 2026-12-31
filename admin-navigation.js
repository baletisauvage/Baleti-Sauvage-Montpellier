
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
        // On mobile a focused field hides the fixed bottom nav. Keep that
        // state through a pointer gesture: blur happens between pointerdown
        // and pointerup, and showing the nav then can steal the click.
        let held = false, pointer = null, releaseTimer = 0, oldDisplay = "", oldPriority = "";
        function release() {
          clearTimeout(releaseTimer);
          pointer = null;
          if (!held) return;
          held = false;
          if (oldDisplay) nav.style.setProperty("display", oldDisplay, oldPriority);
          else nav.style.removeProperty("display");
        }
        function releaseAfter(delay) {
          clearTimeout(releaseTimer);
          releaseTimer = setTimeout(release, delay);
        }
        document.addEventListener("pointerdown", (e) => {
          if (!e.isPrimary || e.button !== 0) return;
          if (!matchMedia("(max-width: 700px)").matches || nav.hidden || nav.contains(e.target)) {
            release();
            return;
          }
          if (!held && (!document.activeElement?.matches("input,textarea,select") || getComputedStyle(nav).display !== "none")) return;
          clearTimeout(releaseTimer);
          if (!held) {
            oldDisplay = nav.style.getPropertyValue("display");
            oldPriority = nav.style.getPropertyPriority("display");
            nav.style.setProperty("display", "none", "important");
            held = true;
          }
          pointer = e.pointerId;
        }, true);
        document.addEventListener("pointerup", (e) => {
          if (!held || pointer !== e.pointerId) return;
          pointer = null;
          releaseAfter(400); // also release if a gesture produces no click
        }, true);
        document.addEventListener("click", () => {
          if (held && pointer === null) releaseAfter(0);
        }, true);
        document.addEventListener("pointercancel", (e) => {
          if (held && pointer === e.pointerId) release();
        }, true);
        window.addEventListener("blur", release);
        nav.querySelector("button").onclick = () => {
          if (d.showModal) d.showModal();
          else location.href = "admin.html";
        };
        if (location.hash === "#storagePanel") {
          const t = document.getElementById("storageToggle");
          if (t && t.getAttribute("aria-expanded") === "false") t.click();
        }
      })();