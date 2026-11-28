(function () {
  "use strict";

  var THEME_KEY = "grindguard-theme";

  var CHECK_IDS = [
    "site",
    "team",
    "contract",
    "token",
    "costs",
    "marketing",
    "domain",
    "social",
    "faucet",
    "payout"
  ];

  var GROUPS = [
    ["site", "team", "domain", "social"],
    ["contract", "token", "marketing"],
    ["costs", "faucet", "payout"]
  ];

  var VERDICT_MEANINGS = {
    GRIND: "Strong public evidence. Read the checks below before you commit time or funds.",
    CAUTION: "Mixed or incomplete evidence. Check the failed and unknown rows before you proceed.",
    SKIP: "Weak or missing public evidence. Do not commit time or funds on this program."
  };

  var IDLE_MEANING = "Run a verification to see the verdict, the score, and the evidence for each check.";
  var IDLE_VERDICT = "No verdict yet";
  var IDLE_SCORE = "--/100";
  var NO_AI_NOTE = "No AI explanation for this run";

  var EMPTY_URL_MESSAGE = "Enter a program URL first.";
  var INVALID_URL_MESSAGE = "That URL is not a valid http or https address.";
  var VALID_URL_MESSAGE = "URL format valid.";
  var TIMEOUT_MESSAGE = "The server took too long to answer. The checks may still be running on the server. Retry the verification.";
  var CONNECTION_MESSAGE = "The verification request failed. Check your connection and retry.";
  var FORMAT_MESSAGE = "The server returned results in an unexpected format. Retry the verification.";
  var RATE_LIMIT_MESSAGE = "Too many requests. Wait a minute, then retry.";

  var isRunning = false;
  var lastUrl = "";
  var abortController = null;
  var runId = 0;
  var currentRunId = 0;
  var timedOut = false;
  var elapsedTimer = null;
  var runStartTime = 0;
  var toastTimer = null;
  var toastHideTimer = null;
  var toastRemaining = 0;
  var toastStartedAt = 0;

  function $(id) {
    return document.getElementById(id);
  }

  function initTheme() {
    var stored = null;
    try {
      stored = localStorage.getItem(THEME_KEY);
    } catch (e) {
      stored = null;
    }
    var theme = "dark";
    if (stored === "light" || stored === "dark") {
      theme = stored;
    } else if (
      window.matchMedia &&
      window.matchMedia("(prefers-color-scheme: dark)").matches
    ) {
      theme = "dark";
    } else {
      theme = "light";
    }
    document.documentElement.setAttribute("data-theme", theme);

    var toggle = $("theme-toggle");
    if (toggle) {
      toggle.setAttribute("aria-pressed", theme === "dark" ? "true" : "false");
      toggle.addEventListener("click", function () {
        var current = document.documentElement.getAttribute("data-theme");
        var next = current === "light" ? "dark" : "light";
        document.documentElement.setAttribute("data-theme", next);
        toggle.setAttribute("aria-pressed", next === "dark" ? "true" : "false");
        try {
          localStorage.setItem(THEME_KEY, next);
        } catch (e) {
          /* Storage unavailable. The theme still applies for this page load. */
        }
      });
    }
  }

  function setHealth(state, text) {
    var badge = $("health-badge");
    var label = $("health-text");
    if (badge) badge.setAttribute("data-state", state);
    if (label) label.textContent = text;
  }

  function initHealth() {
    setHealth("checking", "API checking");
    var controller = new AbortController();
    var timer = setTimeout(function () {
      controller.abort();
    }, 5000);
    fetch("/api/health", { signal: controller.signal })
      .then(function (res) {
        clearTimeout(timer);
        if (!res.ok) {
          setHealth("unreachable", "API unreachable");
          return null;
        }
        return res.json().catch(function () {
          return null;
        });
      })
      .then(function (data) {
        if (!data) {
          setHealth("unreachable", "API unreachable");
          return;
        }
        if (data.status === "ok") {
          setHealth("healthy", "API healthy");
        } else {
          setHealth("degraded", "API degraded");
        }
      })
      .catch(function () {
        clearTimeout(timer);
        setHealth("unreachable", "API unreachable");
      });
  }

  function pad2(n) {
    return String(n).padStart(2, "0");
  }

  function formatClockUTC(date) {
    return pad2(date.getUTCHours()) + ":" + pad2(date.getUTCMinutes()) + ":" + pad2(date.getUTCSeconds());
  }

  function formatTime(isoString) {
    if (!isoString) return "--:--:--";
    var date = new Date(isoString);
    if (isNaN(date.getTime())) return "--:--:--";
    return formatClockUTC(date);
  }

  function formatElapsed(seconds) {
    var m = Math.floor(seconds / 60);
    var s = seconds % 60;
    return pad2(m) + ":" + pad2(s);
  }

  function formatScoreNumber(score) {
    if (Number.isInteger(score)) return String(score);
    return score.toFixed(1);
  }

  function formatScore(score) {
    return formatScoreNumber(score) + "/100";
  }

  function isValidHttpUrl(string) {
    try {
      var url = new URL(string);
      return url.protocol === "http:" || url.protocol === "https:";
    } catch (_) {
      return false;
    }
  }

  function hostOf(urlString) {
    try {
      return new URL(urlString).hostname;
    } catch (_) {
      return null;
    }
  }

  function setFieldState(state, message) {
    var input = $("program-url");
    var msgEl = $("url-field-message");
    if (msgEl) {
      msgEl.textContent = message || "";
      msgEl.classList.remove("error", "valid");
      if (state === "error") msgEl.classList.add("error");
      if (state === "valid") msgEl.classList.add("valid");
    }
    if (input) {
      input.classList.remove("error", "valid");
      if (state === "error") {
        input.classList.add("error");
        input.setAttribute("aria-invalid", "true");
      } else {
        input.removeAttribute("aria-invalid");
        if (state === "valid") input.classList.add("valid");
      }
    }
  }

  function validateField(showMessage) {
    var input = $("program-url");
    if (!input) return false;
    var value = input.value.trim();
    if (!value) {
      if (showMessage) setFieldState("error", EMPTY_URL_MESSAGE);
      return false;
    }
    if (!isValidHttpUrl(value)) {
      if (showMessage) setFieldState("error", INVALID_URL_MESSAGE);
      return false;
    }
    if (showMessage) setFieldState("valid", VALID_URL_MESSAGE);
    return true;
  }

  function setControlsDisabled(disabled) {
    var verifyBtn = $("verify-btn");
    var urlInput = $("program-url");
    var retryBtn = $("retry-btn");
    if (verifyBtn) verifyBtn.disabled = disabled;
    if (urlInput) urlInput.disabled = disabled;
    if (retryBtn) retryBtn.disabled = disabled;
    var chips = document.querySelectorAll(".example-chip");
    for (var i = 0; i < chips.length; i++) {
      chips[i].disabled = disabled;
    }
  }

  function showSkeleton(show) {
    var groups = document.querySelectorAll(".inspector-group");
    for (var i = 0; i < groups.length; i++) {
      var rows = groups[i].querySelector(".group-rows");
      var skeleton = groups[i].querySelector(".skeleton-group");
      if (rows) rows.hidden = show;
      if (skeleton) skeleton.hidden = !show;
    }
  }

  function resetRowToQueued(row) {
    var pill = row.querySelector(".status-pill");
    var word = row.querySelector(".pill-word");
    if (pill) pill.setAttribute("data-status", "queued");
    if (word) word.textContent = "QUEUED";
    var evidence = row.querySelector(".row-evidence");
    if (evidence) {
      evidence.textContent = "Awaiting check execution.";
      evidence.classList.remove("expanded");
    }
    var moreBtn = row.querySelector(".show-more");
    if (moreBtn) {
      moreBtn.hidden = true;
      moreBtn.textContent = "Show more";
      moreBtn.setAttribute("aria-expanded", "false");
    }
    var footer = row.querySelector(".row-footer");
    if (footer) footer.hidden = true;
  }

  function resetAllRows() {
    for (var i = 0; i < CHECK_IDS.length; i++) {
      var row = document.querySelector('.inspector-row[data-check="' + CHECK_IDS[i] + '"]');
      if (row) resetRowToQueued(row);
    }
  }

  function setVerdictIdle() {
    var stamp = $("verdict-stamp");
    var word = stamp ? stamp.querySelector(".verdict-word") : null;
    var score = $("score-value");
    var meaning = $("verdict-meaning");
    var placeholder = $("threshold-placeholder");
    var bar = $("threshold-bar");
    if (word) word.textContent = IDLE_VERDICT;
    if (score) score.textContent = IDLE_SCORE;
    if (meaning) meaning.textContent = IDLE_MEANING;
    if (stamp) {
      stamp.removeAttribute("data-verdict");
      stamp.classList.remove("verdict-flash");
    }
    if (placeholder) placeholder.hidden = false;
    if (bar) bar.hidden = true;
  }

  function addFeedEntry(text) {
    var feed = $("run-feed");
    if (!feed) return;
    var item = document.createElement("li");
    item.textContent = text;
    feed.appendChild(item);
  }

  function clearFeed() {
    var feed = $("run-feed");
    if (feed) feed.innerHTML = "";
  }

  function startElapsed() {
    stopElapsed();
    runStartTime = Date.now();
    var statusLine = $("status-line");
    if (statusLine) statusLine.textContent = "Verification running. Elapsed 00:00.";
    elapsedTimer = setInterval(function () {
      var seconds = Math.floor((Date.now() - runStartTime) / 1000);
      var line = $("status-line");
      if (line) line.textContent = "Verification running. Elapsed " + formatElapsed(seconds) + ".";
    }, 1000);
  }

  function stopElapsed() {
    if (elapsedTimer) {
      clearInterval(elapsedTimer);
      elapsedTimer = null;
    }
  }

  function hideToastNow() {
    var toast = $("toast");
    if (!toast) return;
    toast.classList.remove("visible");
    if (toastTimer) {
      clearTimeout(toastTimer);
      toastTimer = null;
    }
    if (toastHideTimer) {
      clearTimeout(toastHideTimer);
      toastHideTimer = null;
    }
    toastHideTimer = setTimeout(function () {
      toast.classList.add("hidden");
      toastHideTimer = null;
    }, 150);
  }

  function showToast(message, kind) {
    var toast = $("toast");
    var text = $("toast-message");
    if (!toast || !text) return;
    if (toastTimer) {
      clearTimeout(toastTimer);
      toastTimer = null;
    }
    if (toastHideTimer) {
      clearTimeout(toastHideTimer);
      toastHideTimer = null;
    }
    text.textContent = message;
    toast.classList.remove("error");
    if (kind === "error") toast.classList.add("error");
    toast.setAttribute("role", kind === "error" ? "alert" : "status");
    toast.classList.remove("hidden");
    void toast.offsetWidth;
    toast.classList.add("visible");
    toastRemaining = 5000;
    toastStartedAt = Date.now();
    toastTimer = setTimeout(hideToastNow, toastRemaining);
  }

  function pauseToast() {
    if (!toastTimer) return;
    clearTimeout(toastTimer);
    toastTimer = null;
    toastRemaining = Math.max(0, toastRemaining - (Date.now() - toastStartedAt));
  }

  function resumeToast() {
    var toast = $("toast");
    if (!toast || toast.classList.contains("hidden")) return;
    if (toastTimer) return;
    toastStartedAt = Date.now();
    toastTimer = setTimeout(hideToastNow, toastRemaining);
  }

  function showError(msg, withFeedEntry) {
    stopElapsed();
    clearFeed();
    var errorState = $("error-state");
    var errorMsg = $("error-message");
    var emptyState = $("empty-state");
    var statusLine = $("status-line");

    showSkeleton(false);
    if (emptyState) emptyState.classList.add("hidden");
    if (errorMsg) errorMsg.textContent = msg;
    if (errorState) errorState.classList.remove("hidden");
    if (statusLine) statusLine.textContent = "Verification failed.";
    if (withFeedEntry) {
      addFeedEntry("Run failed at " + formatClockUTC(new Date()) + " UTC. " + msg);
    }

    setVerdictIdle();
    resetAllRows();
    setControlsDisabled(false);
    isRunning = false;
    showToast(msg, "error");
  }

  function applyStagger() {
    for (var g = 0; g < GROUPS.length; g++) {
      for (var i = 0; i < GROUPS[g].length; i++) {
        (function (checkId, delay) {
          var row = document.querySelector('.inspector-row[data-check="' + checkId + '"]');
          if (!row) return;
          row.style.transitionDelay = delay + "ms";
          row.classList.add("row-entering");
          requestAnimationFrame(function () {
            requestAnimationFrame(function () {
              row.classList.remove("row-entering");
            });
          });
          setTimeout(function () {
            row.style.transitionDelay = "";
          }, 600);
        })(GROUPS[g][i], i * 40);
      }
    }
  }

  function checkClamp(row) {
    var evidence = row.querySelector(".row-evidence");
    var moreBtn = row.querySelector(".show-more");
    if (!evidence || !moreBtn) return;
    requestAnimationFrame(function () {
      if (evidence.scrollHeight > evidence.clientHeight + 1) {
        moreBtn.hidden = false;
      } else {
        moreBtn.hidden = true;
      }
    });
  }

  function populateRow(check) {
    var row = document.querySelector('.inspector-row[data-check="' + check.id + '"]');
    if (!row) return;
    var status = check.status || "unknown";
    var pill = row.querySelector(".status-pill");
    var word = row.querySelector(".pill-word");
    if (pill) pill.setAttribute("data-status", status);
    if (word) word.textContent = status.toUpperCase();

    var evidence = row.querySelector(".row-evidence");
    if (evidence) {
      evidence.textContent =
        check.evidence && check.evidence.trim() !== ""
          ? check.evidence
          : "No evidence recorded.";
      evidence.classList.remove("expanded");
    }
    var moreBtn = row.querySelector(".show-more");
    if (moreBtn) {
      moreBtn.hidden = true;
      moreBtn.textContent = "Show more";
      moreBtn.setAttribute("aria-expanded", "false");
    }

    var footer = row.querySelector(".row-footer");
    var link = row.querySelector(".evidence-link");
    var host = row.querySelector(".link-host");
    var noSource = row.querySelector(".no-source");
    var time = row.querySelector(".row-time");
    if (footer) footer.hidden = false;
    if (time) time.textContent = formatTime(check.timestamp) + " UTC";
    var hostName = isValidHttpUrl(check.source) ? hostOf(check.source) : null;
    if (hostName && link) {
      link.href = check.source;
      link.setAttribute("title", check.source);
      if (host) host.textContent = hostName;
      link.hidden = false;
      if (noSource) noSource.hidden = true;
    } else {
      if (link) link.hidden = true;
      if (noSource) noSource.hidden = false;
    }
    checkClamp(row);
  }

  function runVerification() {
    if (isRunning) return;

    var urlInput = $("program-url");
    if (!urlInput) return;

    var rawUrl = urlInput.value.trim();
    if (!rawUrl) {
      setFieldState("error", EMPTY_URL_MESSAGE);
      showError(EMPTY_URL_MESSAGE, false);
      return;
    }
    if (!isValidHttpUrl(rawUrl)) {
      setFieldState("error", INVALID_URL_MESSAGE);
      showError(INVALID_URL_MESSAGE, false);
      return;
    }
    setFieldState("neutral", "");

    isRunning = true;
    lastUrl = rawUrl;
    runId += 1;
    currentRunId = runId;
    timedOut = false;

    var errorState = $("error-state");
    var emptyState = $("empty-state");
    var statusLine = $("status-line");
    var verifyBtn = $("verify-btn");
    var stamp = $("verdict-stamp");
    var verdictWord = stamp ? stamp.querySelector(".verdict-word") : null;
    var scoreValue = $("score-value");
    var aiNote = $("ai-note");

    if (errorState) errorState.classList.add("hidden");
    if (emptyState) emptyState.classList.add("hidden");
    resetAllRows();
    showSkeleton(true);

    if (verdictWord) verdictWord.textContent = "Scanning";
    if (scoreValue) scoreValue.textContent = IDLE_SCORE;
    var verdictMeaning = $("verdict-meaning");
    if (verdictMeaning) verdictMeaning.textContent = IDLE_MEANING;
    if (stamp) {
      stamp.removeAttribute("data-verdict");
      stamp.classList.remove("verdict-flash");
    }
    var placeholder = $("threshold-placeholder");
    var bar = $("threshold-bar");
    if (placeholder) placeholder.hidden = false;
    if (bar) bar.hidden = true;
    if (aiNote) aiNote.textContent = NO_AI_NOTE;
    if (verifyBtn) verifyBtn.textContent = "Verifying...";
    setControlsDisabled(true);

    clearFeed();
    addFeedEntry("Run started at " + formatClockUTC(new Date()) + " UTC. Ten checks requested.");
    addFeedEntry("Request sent. Waiting for one response with all ten results.");
    startElapsed();

    if (abortController) {
      try {
        abortController.abort();
      } catch (e) {
        /* A settled controller needs no handling. */
      }
    }
    abortController = new AbortController();
    var thisRunId = currentRunId;

    var timeoutId = setTimeout(function () {
      timedOut = true;
      if (abortController) abortController.abort();
    }, 60000);

    fetch("/api/verify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url: rawUrl }),
      signal: abortController.signal
    })
      .then(function (res) {
        clearTimeout(timeoutId);
        if (!res.ok) {
          if (res.status === 429) {
            throw new Error(RATE_LIMIT_MESSAGE);
          }
          return res.json().catch(function () {
            return {};
          }).then(function (errData) {
            var message =
              errData.error ||
              "Server responded with status " + res.status + ".";
            throw new Error(message);
          });
        }
        return res.json();
      })
      .then(function (data) {
        if (thisRunId !== currentRunId) return;
        if (!data || !Array.isArray(data.checks)) {
          showError(FORMAT_MESSAGE, true);
          return;
        }
        stopElapsed();
        showSkeleton(false);

        var verdict = data.verdict || "SKIP";
        var score = typeof data.score === "number" ? data.score : 0;
        var checks = data.checks;

        if (verdictWord) verdictWord.textContent = verdict;
        if (scoreValue) scoreValue.textContent = formatScore(score);
        var meaning = $("verdict-meaning");
        if (meaning) meaning.textContent = VERDICT_MEANINGS[verdict] || VERDICT_MEANINGS.SKIP;
        if (stamp) {
          stamp.setAttribute("data-verdict", verdict);
          stamp.classList.add("verdict-flash");
          requestAnimationFrame(function () {
            requestAnimationFrame(function () {
              stamp.classList.remove("verdict-flash");
            });
          });
        }
        if (placeholder) placeholder.hidden = true;
        if (bar) {
          bar.hidden = false;
          bar.setAttribute("aria-label", "Score " + formatScoreNumber(score) + " of 100, band " + verdict + ".");
        }
        var marker = $("threshold-marker");
        if (marker) {
          var trackEl = marker.parentElement;
          var trackWidth = trackEl ? trackEl.clientWidth : 0;
          var minLeft = trackWidth > 0 ? (1 / trackWidth) * 100 : 0.5;
          marker.style.left = Math.max(minLeft, Math.min(100, score)) + "%";
        }

        if (statusLine) {
          statusLine.textContent =
            "Done. Verdict: " + verdict + ", score " + formatScoreNumber(score) + ".";
        }
        addFeedEntry("Response received at " + formatClockUTC(new Date()) + " UTC. Ten results recorded.");

        for (var i = 0; i < checks.length; i++) {
          var check = checks[i];
          if (!check || !check.id) continue;
          populateRow(check);
        }
        applyStagger();

        if (
          data.aiGenerated &&
          typeof data.aiExplanation === "string" &&
          data.aiExplanation.trim() !== ""
        ) {
          if (aiNote) {
            if (typeof window.renderAiMarkdown === "function") {
              aiNote.innerHTML =
                "AI explanation: " + window.renderAiMarkdown(data.aiExplanation);
            } else {
              aiNote.textContent = "AI explanation: " + data.aiExplanation;
            }
          }
        } else {
          if (aiNote) aiNote.textContent = NO_AI_NOTE;
        }

        if (verifyBtn) verifyBtn.textContent = "Run verification";
        setControlsDisabled(false);
        isRunning = false;
        showToast(
          "Verification done. Verdict: " + verdict + ", score " + formatScoreNumber(score) + ".",
          "success"
        );
      })
      .catch(function (err) {
        clearTimeout(timeoutId);
        if (thisRunId !== currentRunId) return;
        if (err.name === "AbortError") {
          if (timedOut) {
            showError(TIMEOUT_MESSAGE, true);
          } else {
            showError(CONNECTION_MESSAGE, true);
          }
        } else {
          showError(
            err.message || CONNECTION_MESSAGE,
            true
          );
        }
      });
  }

  function bindExampleChips() {
    var examples = [
      { id: "example-flop" },
      { id: "example-orbinum" },
      { id: "example-dead" }
    ];

    for (var i = 0; i < examples.length; i++) {
      (function (id) {
        var btn = $(id);
        if (btn) {
          btn.addEventListener("click", function () {
            if (isRunning) return;
            var url = btn.getAttribute("data-url");
            var urlInput = $("program-url");
            if (url && urlInput) {
              urlInput.value = url;
              setFieldState("neutral", "");
              runVerification();
            }
          });
        }
      })(examples[i].id);
    }
  }

  function bindShowMore() {
    var buttons = document.querySelectorAll(".show-more");
    for (var i = 0; i < buttons.length; i++) {
      buttons[i].addEventListener("click", function () {
        var row = this.closest(".inspector-row");
        var evidence = row ? row.querySelector(".row-evidence") : null;
        if (!evidence) return;
        var expanded = evidence.classList.toggle("expanded");
        this.textContent = expanded ? "Show less" : "Show more";
        this.setAttribute("aria-expanded", expanded ? "true" : "false");
      });
    }
  }

  function init() {
    initTheme();
    initHealth();
    bindExampleChips();
    bindShowMore();

    var verifyBtn = $("verify-btn");
    if (verifyBtn) {
      verifyBtn.addEventListener("click", function () {
        runVerification();
      });
    }

    var urlInput = $("program-url");
    if (urlInput) {
      urlInput.addEventListener("keydown", function (e) {
        if (e.key === "Enter") {
          runVerification();
        }
      });
      urlInput.addEventListener("blur", function () {
        if (urlInput.value.trim() === "") {
          setFieldState("neutral", "");
          return;
        }
        validateField(true);
      });
      urlInput.addEventListener("input", function () {
        setFieldState("neutral", "");
      });
    }

    var retryBtn = $("retry-btn");
    if (retryBtn) {
      retryBtn.addEventListener("click", function () {
        if (isRunning) return;
        var input = $("program-url");
        if (input && lastUrl) {
          input.value = lastUrl;
        }
        runVerification();
      });
    }

    var limitsToggle = $("limits-toggle");
    if (limitsToggle) {
      limitsToggle.addEventListener("click", function () {
        var full = $("limits-full");
        if (!full) return;
        var willShow = full.hidden;
        full.hidden = !willShow;
        limitsToggle.setAttribute("aria-expanded", willShow ? "true" : "false");
      });
    }

    var toast = $("toast");
    if (toast) {
      toast.addEventListener("mouseenter", pauseToast);
      toast.addEventListener("mouseleave", resumeToast);
      toast.addEventListener("focusin", pauseToast);
      toast.addEventListener("focusout", resumeToast);
    }
    var toastClose = $("toast-close");
    if (toastClose) {
      toastClose.addEventListener("click", hideToastNow);
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
