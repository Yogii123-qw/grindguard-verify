(function () {
  "use strict";

  const CHECK_IDS = [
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

  let isRunning = false;
  let lastUrl = "";
  let abortController = null;

  function initTheme() {
    const saved = localStorage.getItem("grindguard-theme");
    let theme = "dark";
    if (saved === "light" || saved === "dark") {
      theme = saved;
    } else if (
      window.matchMedia &&
      window.matchMedia("(prefers-color-scheme: light)").matches
    ) {
      theme = "light";
    }
    document.documentElement.setAttribute("data-theme", theme);

    const toggle = document.getElementById("theme-toggle");
    if (toggle) {
      toggle.addEventListener("click", function () {
        const current = document.documentElement.getAttribute("data-theme");
        const next = current === "light" ? "dark" : "light";
        document.documentElement.setAttribute("data-theme", next);
        localStorage.setItem("grindguard-theme", next);
      });
    }
  }

  function formatTime(isoString) {
    if (!isoString) return "--:--:--";
    const date = new Date(isoString);
    if (isNaN(date.getTime())) return "--:--:--";
    const hours = String(date.getUTCHours()).padStart(2, "0");
    const minutes = String(date.getUTCMinutes()).padStart(2, "0");
    const seconds = String(date.getUTCSeconds()).padStart(2, "0");
    return hours + ":" + minutes + ":" + seconds;
  }

  function setCheckProgressStatus(checkId, status) {
    const row = document.querySelector(
      '.progress-row[data-check="' + checkId + '"]'
    );
    if (row) {
      const st = row.querySelector(".check-status");
      if (st) st.textContent = status;
    }
  }

  function resetAllCheckStatuses(status) {
    for (let i = 0; i < CHECK_IDS.length; i++) {
      setCheckProgressStatus(CHECK_IDS[i], status);
    }
  }

  function showError(msg) {
    const errorState = document.getElementById("error-state");
    const errorMsg = document.getElementById("error-message");
    const emptyState = document.getElementById("empty-state");
    const skeleton = document.getElementById("loading-skeleton");
    const checksGrid = document.getElementById("checks-grid");
    const statusLine = document.getElementById("status-line");
    const verifyBtn = document.getElementById("verify-btn");

    if (emptyState) emptyState.classList.add("hidden");
    if (skeleton) skeleton.classList.add("hidden");
    if (checksGrid) checksGrid.classList.add("hidden");

    if (errorMsg) errorMsg.textContent = msg;
    if (errorState) errorState.classList.remove("hidden");
    if (statusLine) statusLine.textContent = "Verification failed.";
    if (verifyBtn) verifyBtn.disabled = false;

    resetAllCheckStatuses("queued");
    isRunning = false;
  }

  function isValidHttpUrl(string) {
    try {
      const url = new URL(string);
      return url.protocol === "http:" || url.protocol === "https:";
    } catch (_) {
      return false;
    }
  }

  function runVerification() {
    if (isRunning) return;

    const urlInput = document.getElementById("program-url");
    if (!urlInput) return;

    const rawUrl = urlInput.value.trim();
    if (!rawUrl) {
      showError("Enter a program URL first.");
      return;
    }

    if (!isValidHttpUrl(rawUrl)) {
      showError("That URL is not a valid http or https address.");
      return;
    }

    isRunning = true;
    lastUrl = rawUrl;

    const errorState = document.getElementById("error-state");
    const emptyState = document.getElementById("empty-state");
    const skeleton = document.getElementById("loading-skeleton");
    const checksGrid = document.getElementById("checks-grid");
    const statusLine = document.getElementById("status-line");
    const verifyBtn = document.getElementById("verify-btn");
    const verdictStamp = document.getElementById("verdict-stamp");
    const verdictWord = verdictStamp
      ? verdictStamp.querySelector(".verdict-word")
      : null;
    const scoreValue = document.getElementById("score-value");
    const aiNote = document.getElementById("ai-note");

    if (errorState) errorState.classList.add("hidden");
    if (emptyState) emptyState.classList.add("hidden");
    if (checksGrid) checksGrid.classList.add("hidden");
    if (skeleton) skeleton.classList.remove("hidden");

    resetAllCheckStatuses("running");

    if (statusLine) statusLine.textContent = "Running ten live checks.";
    if (verdictWord) verdictWord.textContent = "Scanning";
    if (scoreValue) scoreValue.textContent = "--/100";
    if (verdictStamp) verdictStamp.removeAttribute("data-verdict");
    if (aiNote) aiNote.textContent = "No AI explanation for this run";
    if (verifyBtn) verifyBtn.disabled = true;

    if (abortController) {
      abortController.abort();
    }
    abortController = new AbortController();

    const timeoutId = setTimeout(function () {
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
          return res.json().catch(function () {
            return {};
          }).then(function (errData) {
            const message =
              errData.error ||
              "Server responded with status " + res.status + ".";
            throw new Error(message);
          });
        }
        return res.json();
      })
      .then(function (data) {
        if (skeleton) skeleton.classList.add("hidden");
        if (checksGrid) checksGrid.classList.remove("hidden");

        const verdict = data.verdict || "SKIP";
        const score = typeof data.score === "number" ? data.score : 0;
        const checks = Array.isArray(data.checks) ? data.checks : [];

        if (verdictWord) verdictWord.textContent = verdict;
        if (scoreValue) scoreValue.textContent = score + "/100";
        if (verdictStamp) {
          verdictStamp.setAttribute("data-verdict", verdict);
          verdictStamp.classList.add("verdict-landed");
          setTimeout(function () {
            verdictStamp.classList.remove("verdict-landed");
          }, 300);
        }

        if (statusLine) {
          statusLine.textContent =
            "Done. Verdict: " + verdict + ", score " + score + ".";
        }

        for (let i = 0; i < checks.length; i++) {
          const check = checks.json || checks[i];
          if (!check || !check.id) continue;

          setCheckProgressStatus(check.id, check.status || "unknown");

          const card = document.querySelector(
            '.evidence-card[data-check="' + check.id + '"]'
          );
          if (card) {
            const cardStatus = card.querySelector(".card-status");
            const cardEvidence = card.querySelector(".card-evidence");
            const cardLink = card.querySelector(".card-link");
            const cardTime = card.querySelector(".card-time");

            if (cardStatus) cardStatus.textContent = check.status || "unknown";
            if (cardEvidence) {
              cardEvidence.textContent =
                check.evidence && check.evidence.trim() !== ""
                  ? check.evidence
                  : "No evidence recorded.";
            }
            if (cardLink) {
              const sourceUrl = check.source;
              if (isValidHttpUrl(sourceUrl)) {
                cardLink.href = sourceUrl;
              } else {
                cardLink.href = rawUrl;
              }
            }
            if (cardTime) {
              cardTime.textContent = formatTime(check.timestamp);
            }
          }
        }

        if (
          data.aiGenerated &&
          typeof data.aiExplanation === "string" &&
          data.aiExplanation.trim() !== ""
        ) {
          if (aiNote) aiNote.textContent = "AI explanation: " + data.aiExplanation;
        } else {
          if (aiNote) aiNote.textContent = "No AI explanation for this run";
        }

        if (verifyBtn) verifyBtn.disabled = false;
        isRunning = false;
      })
      .catch(function (err) {
        clearTimeout(timeoutId);
        if (err.name === "AbortError") {
          showError(
            "The verification request failed. Check your connection and retry."
          );
        } else {
          showError(
            err.message ||
              "The verification request failed. Check your connection and retry."
          );
        }
      });
  }

  function bindExampleChips() {
    const examples = [
      { id: "example-flop" },
      { id: "example-orbinum" },
      { id: "example-dead" }
    ];

    for (let i = 0; i < examples.length; i++) {
      const btn = document.getElementById(examples[i].id);
      if (btn) {
        btn.addEventListener("click", function () {
          const url = btn.getAttribute("data-url");
          const urlInput = document.getElementById("program-url");
          if (url && urlInput) {
            urlInput.value = url;
            runVerification();
          }
        });
      }
    }
  }

  function init() {
    initTheme();
    bindExampleChips();

    const verifyBtn = document.getElementById("verify-btn");
    if (verifyBtn) {
      verifyBtn.addEventListener("click", function () {
        runVerification();
      });
    }

    const urlInput = document.getElementById("program-url");
    if (urlInput) {
      urlInput.addEventListener("keydown", function (e) {
        if (e.key === "Enter") {
          runVerification();
        }
      });
    }

    const retryBtn = document.getElementById("retry-btn");
    if (retryBtn) {
      retryBtn.addEventListener("click", function () {
        const urlInput = document.getElementById("program-url");
        if (urlInput && lastUrl) {
          urlInput.value = lastUrl;
        }
        runVerification();
      });
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
