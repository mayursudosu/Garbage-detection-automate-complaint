/**
 * Universal Dark / Light Theme Controller for CleanStreet
 * Loaded synchronously in <head> on both index.html and admin.html to prevent theme flash.
 */
(function () {
  var STORAGE_KEY = "cleanstreet_theme";
  var root = document.documentElement;

  var SUN_SVG =
    '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<circle cx="12" cy="12" r="5"/>' +
    '<line x1="12" y1="1" x2="12" y2="3"/><line x1="12" y1="21" x2="12" y2="23"/>' +
    '<line x1="4.22" y1="4.22" x2="5.64" y2="5.64"/><line x1="18.36" y1="18.36" x2="19.78" y2="19.78"/>' +
    '<line x1="1" y1="12" x2="3" y2="12"/><line x1="21" y1="12" x2="23" y2="12"/>' +
    '<line x1="4.22" y1="19.78" x2="5.64" y2="18.36"/><line x1="18.36" y1="5.64" x2="19.78" y2="4.22"/>' +
    "</svg>";

  var MOON_SVG =
    '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/>' +
    "</svg>";

  function getPreferred() {
    try {
      var saved = localStorage.getItem(STORAGE_KEY);
      if (saved === "dark" || saved === "light") return saved;
    } catch (e) {}
    if (window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches) {
      return "dark";
    }
    return "light";
  }

  function updateButtons(theme) {
    var isDark = theme === "dark";
    var btns = document.querySelectorAll("[data-theme-toggle]");
    for (var i = 0; i < btns.length; i++) {
      var btn = btns[i];
      btn.setAttribute("aria-pressed", String(isDark));
      btn.setAttribute("title", isDark ? "Switch to light mode" : "Switch to dark mode");
      btn.setAttribute("aria-label", isDark ? "Switch to light mode" : "Switch to dark mode");
      var showLabel = btn.dataset.themeLabel === "true";
      btn.innerHTML =
        (isDark ? SUN_SVG : MOON_SVG) +
        (showLabel ? "<span>" + (isDark ? "Light" : "Dark") + "</span>" : "");
    }
  }

  function applyTheme(theme, persist) {
    var next = theme === "dark" ? "dark" : "light";
    root.dataset.theme = next;
    root.style.colorScheme = next;
    if (persist) {
      try {
        localStorage.setItem(STORAGE_KEY, next);
      } catch (e) {}
    }
    updateButtons(next);
  }

  // Apply immediately before first paint
  applyTheme(getPreferred(), false);

  window.CleanStreetTheme = {
    get: function () {
      return root.dataset.theme === "dark" ? "dark" : "light";
    },
    set: function (theme) {
      applyTheme(theme, true);
    },
    toggle: function () {
      applyTheme(this.get() === "dark" ? "light" : "dark", true);
    },
  };

  function bindToggles() {
    updateButtons(window.CleanStreetTheme.get());
    var btns = document.querySelectorAll("[data-theme-toggle]");
    for (var i = 0; i < btns.length; i++) {
      if (btns[i].dataset.themeBound) continue;
      btns[i].dataset.themeBound = "1";
      btns[i].addEventListener("click", function () {
        window.CleanStreetTheme.toggle();
      });
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", bindToggles);
  } else {
    bindToggles();
  }

  // Sync theme across tabs (e.g. citizen tab <-> /meisadmin tab)
  window.addEventListener("storage", function (e) {
    if (e.key === STORAGE_KEY && (e.newValue === "dark" || e.newValue === "light")) {
      applyTheme(e.newValue, false);
    }
  });
})();
