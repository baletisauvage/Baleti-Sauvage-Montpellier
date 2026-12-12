
      (() => {
        const key = "baleti_admin_nav_counts_v1",
          nav = document.querySelector(".ba-bottom"),
          more = document.querySelector(".ba-more"),
          home = document.querySelector(".admin-menu");
        if (!nav || !more) return;
        let counts = {};
        try {
          counts = JSON.parse(sessionStorage.getItem(key) || "{}") || {};
        } catch (e) {}
        const section = (a) =>
          (a.getAttribute("href") || "").match(/^admin-([a-z]+)\.html/)?.[1];
        const number = (v) => Math.max(0, Number(v) || 0);
        function paint(el, n) {
          let b = el.querySelector(".ba-nav-badge");
          if (!b) {
            b = document.createElement("span");
            b.className = "ba-nav-badge";
            el.append(b);
          }
          b.hidden = !n;
          b.textContent = n > 99 ? "99+" : String(n);
          b.setAttribute("aria-label", n + " notification(s)");
        }
        function draw() {
          nav
            .querySelectorAll("a")
            .forEach((a) => paint(a, number(counts[section(a)])));
          let total = 0;
          more.querySelectorAll("a").forEach((a) => {
            const n = number(counts[section(a)]);
            total += n;
            paint(a, n);
          });
          paint(nav.querySelector("button"), total);
        }
        function save() {
          try {
            sessionStorage.setItem(key, JSON.stringify(counts));
          } catch (e) {}
        }
        function readBadge(b) {
          if (b.hidden) return 0;
          return (
            Number((b.getAttribute("aria-label") || "").match(/^\d+/)?.[0]) ||
            number(b.textContent)
          );
        }
        if (home) {
          const collect = () => {
            home
              .querySelectorAll("[data-badge],#forumUnreadBadge")
              .forEach((b) => {
                counts[b.dataset.badge || "forum"] = readBadge(b);
              });
            save();
            draw();
          };
          new MutationObserver(collect).observe(home, {
            subtree: true,
            childList: true,
            attributes: true,
            attributeFilter: ["hidden", "aria-label"],
          });
          document.addEventListener("baleti:adminloaded", collect);
          const logout = document.getElementById("logout");
          logout?.addEventListener(
            "click",
            () => {
              try {
                sessionStorage.removeItem(key);
              } catch (e) {}
            },
            { capture: true },
          );
        }
        draw();
      })();
    