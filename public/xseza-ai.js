(function () {
  if (window.__XSEZA_AI_LOADED__) return;
  window.__XSEZA_AI_LOADED__ = true;

  const config = window.XSEZA_AI_CONFIG || {};
  const apiBase = String(config.apiBase || "").replace(/\/+$/, "");
  const aiName = String(config.name || "Xseza AI");

  const lang = (() => {
    const docLang = (document.documentElement.getAttribute("lang") || "").toLowerCase();
    const navLang = (navigator.language || "").toLowerCase();
    const pick = (docLang || navLang || "fr").slice(0, 2);
    return ["fr", "ht", "en"].includes(pick) ? pick : "fr";
  })();

  const texts = {
    fr: {
      greet: "Bonjour, je suis {name}. Posez vos questions sur ventes, MonCash, topup ou Boutik.",
      placeholder: "Posez votre question…",
      needLogin: "Connexion requise. Veuillez vous connecter pour activer Xseza AI.",
      summaryTitle: "Résumé du jour",
      boutikTitle: "Conseils Boutik",
      risksTitle: "Risques",
      actionsTitle: "Actions",
      highlightsTitle: "Points clés",
      btnDaily: "Résumé",
      btnBoutik: "Boutik",
      btnSupport: "Support",
      sendLabel: "Envoyer",
      micTitle: "Parler",
      note: "{name} utilise uniquement vos données POS pour répondre.",
      supportPrompt: "Décrivez votre problème et je vais aider.",
      sending: "Envoi…",
      listening: "Écoute…",
      error: "Désolé, une erreur est survenue.",
    },
    ht: {
      greet: "Bonjou, mwen se {name}. Poze kestyon sou vant, MonCash, topup, oswa Boutik.",
      placeholder: "Poze kestyon ou…",
      needLogin: "Tanpri konekte pou itilize Xseza AI.",
      summaryTitle: "Rezime jodi a",
      boutikTitle: "Konsèy Boutik",
      risksTitle: "Risk",
      actionsTitle: "Aksyon",
      highlightsTitle: "Pwen kle",
      btnDaily: "Rezime",
      btnBoutik: "Boutik",
      btnSupport: "Sipò",
      sendLabel: "Voye",
      micTitle: "Pale",
      note: "{name} itilize done POS ou sèlman pou reponn.",
      supportPrompt: "Dekri pwoblèm ou, m ap ede w.",
      sending: "M ap voye…",
      listening: "M ap koute…",
      error: "Pardon, te gen yon erè.",
    },
    en: {
      greet: "Hi, I'm {name}. Ask about sales, MonCash, topups, or Boutik.",
      placeholder: "Ask your question…",
      needLogin: "Please sign in to use Xseza AI.",
      summaryTitle: "Daily summary",
      boutikTitle: "Boutik insights",
      risksTitle: "Risks",
      actionsTitle: "Actions",
      highlightsTitle: "Highlights",
      btnDaily: "Summary",
      btnBoutik: "Boutik",
      btnSupport: "Support",
      sendLabel: "Send",
      micTitle: "Speak",
      note: "{name} replies using your POS data only.",
      supportPrompt: "Describe your issue and I will help.",
      sending: "Sending…",
      listening: "Listening…",
      error: "Sorry, something went wrong.",
    },
  };

  const t = texts[lang] || texts.fr;
  const formatText = (value) => String(value || "").replace(/\{name\}/g, aiName);

  const getResellerId = () =>
    config.resellerId ||
    localStorage.getItem("SEZACASH_RESELLER_ID") ||
    localStorage.getItem("SEZAPAY_RESELLER_ID") ||
    "";

  const createEl = (tag, className, text) => {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (text != null) el.textContent = text;
    return el;
  };

  const root = document.createElement("div");
  root.id = "xseza-ai-root";
  root.innerHTML = `
    <button class="xseza-ai-fab" aria-label="Open Xseza AI">
      <svg class="xseza-ai-fab-icon" viewBox="0 0 24 24" aria-hidden="true">
        <path fill="currentColor" d="M12 2c3.9 0 7 2.7 7 6.1v3.6c0 1.1-.5 2.1-1.4 2.9l-1.2 1.1v2.1c0 1.2-1 2.2-2.2 2.2H9.8c-1.2 0-2.2-1-2.2-2.2v-2.1l-1.2-1.1c-.9-.8-1.4-1.8-1.4-2.9V8.1C5 4.7 8.1 2 12 2Zm-3.3 9.2a1.2 1.2 0 1 1 0-2.4 1.2 1.2 0 0 1 0 2.4Zm6.6 0a1.2 1.2 0 1 1 0-2.4 1.2 1.2 0 0 1 0 2.4ZM8.5 15c1 .8 2.1 1.2 3.5 1.2S14.5 15.8 15.5 15l.9 1.3c-1.3 1-2.8 1.5-4.4 1.5s-3.1-.5-4.4-1.5l.9-1.3Z"/>
      </svg>
    </button>
    <div class="xseza-ai-panel" role="dialog" aria-label="Xseza AI">
      <div class="xseza-ai-header">
        <div>
          <div class="xseza-ai-title">Xseza AI</div>
          <div class="xseza-ai-subtitle">Assistant POS • FR/HT/EN</div>
        </div>
        <button class="xseza-ai-close" aria-label="Close">✕</button>
      </div>
      <div class="xseza-ai-actions">
        <button class="xseza-ai-action" data-action="summary">Summary</button>
        <button class="xseza-ai-action" data-action="boutik">Boutik</button>
        <button class="xseza-ai-action" data-action="help">Support</button>
      </div>
      <div class="xseza-ai-messages" aria-live="polite"></div>
      <div class="xseza-ai-input">
        <textarea class="xseza-ai-textarea" rows="1" placeholder="${t.placeholder}"></textarea>
        <button class="xseza-ai-mic" title="Voice">🎤</button>
        <button class="xseza-ai-send">Send</button>
      </div>
      <div class="xseza-ai-note">Xseza AI utilise uniquement vos données POS pour répondre.</div>
    </div>
  `;

  const mount = () => {
    if (document.getElementById("xseza-ai-root")) return;
    document.body.appendChild(root);
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", mount);
  } else {
    mount();
  }

  const fab = root.querySelector(".xseza-ai-fab");
  const panel = root.querySelector(".xseza-ai-panel");
  const closeBtn = root.querySelector(".xseza-ai-close");
  const messages = root.querySelector(".xseza-ai-messages");
  const textarea = root.querySelector(".xseza-ai-textarea");
  const sendBtn = root.querySelector(".xseza-ai-send");
  const micBtn = root.querySelector(".xseza-ai-mic");
  const actionButtons = root.querySelectorAll(".xseza-ai-action");
  const noteEl = root.querySelector(".xseza-ai-note");
  const titleEl = root.querySelector(".xseza-ai-title");
  const sendLabel = root.querySelector(".xseza-ai-send");

  const summaryBtn = root.querySelector("[data-action='summary']");
  const boutikBtn = root.querySelector("[data-action='boutik']");
  const supportBtn = root.querySelector("[data-action='help']");

  if (summaryBtn) summaryBtn.textContent = t.btnDaily;
  if (boutikBtn) boutikBtn.textContent = t.btnBoutik;
  if (supportBtn) supportBtn.textContent = t.btnSupport;
  if (noteEl) noteEl.textContent = formatText(t.note);
  if (sendLabel) sendLabel.textContent = t.sendLabel;
  if (micBtn) micBtn.title = t.micTitle;
  if (titleEl) titleEl.textContent = aiName;
  if (fab) fab.setAttribute("aria-label", `Open ${aiName}`);
  if (panel) panel.setAttribute("aria-label", aiName);

  let previousResponseId = null;
  let typingEl = null;
  let autoInsightsDone = false;

  const scrollToBottom = () => {
    messages.scrollTop = messages.scrollHeight + 40;
  };

  const addMessage = (text, who = "bot") => {
    const msg = createEl("div", `xseza-ai-msg xseza-ai-msg--${who}`);
    const bubble = createEl("div", "xseza-ai-bubble", text);
    msg.appendChild(bubble);
    messages.appendChild(msg);
    scrollToBottom();
    return bubble;
  };

  const addListMessage = (title, items, who = "bot") => {
    const msg = createEl("div", `xseza-ai-msg xseza-ai-msg--${who}`);
    const bubble = createEl("div", "xseza-ai-bubble");
    const titleEl = createEl("div", null, title);
    titleEl.style.fontWeight = "800";
    bubble.appendChild(titleEl);
    const list = createEl("ul");
    (items || []).forEach((item) => {
      const li = createEl("li", null, item);
      list.appendChild(li);
    });
    bubble.appendChild(list);
    msg.appendChild(bubble);
    messages.appendChild(msg);
    scrollToBottom();
  };

  const setTyping = (show) => {
    if (show && !typingEl) {
      typingEl = addMessage("…", "bot");
      typingEl.style.opacity = "0.6";
    }
    if (!show && typingEl) {
      typingEl.parentElement?.remove();
      typingEl = null;
    }
  };

  const postJson = async (path, body) => {
    const url = apiBase + path;
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "include",
      body: JSON.stringify(body || {}),
    });
    let data = null;
    try { data = await res.json(); } catch {}
    if (!res.ok) {
      const msg = (data && (data.error || data.message)) || `HTTP ${res.status}`;
      throw new Error(msg);
    }
    return data || {};
  };

  const ensureReseller = () => {
    const resellerId = getResellerId();
    if (!resellerId) {
      addMessage(t.needLogin, "bot");
      return null;
    }
    return resellerId;
  };

  const sendChat = async (text) => {
    const resellerId = ensureReseller();
    if (!resellerId) return;
    setTyping(true);
    try {
      const payload = await postJson("/ai/merchant-assistant", {
        question: text,
        resellerId,
        language: lang,
        previousResponseId: previousResponseId || undefined,
      });
      setTyping(false);
      if (payload.answer) {
        addMessage(payload.answer, "bot");
      } else {
        addMessage(t.error, "bot");
      }
      previousResponseId = payload.responseId || null;
    } catch (err) {
      setTyping(false);
      addMessage(err.message || t.error, "bot");
    }
  };

  const fetchSummary = async () => {
    const resellerId = ensureReseller();
    if (!resellerId) return;
    setTyping(true);
    try {
      const payload = await postJson("/ai/daily-summary", {
        resellerId,
        language: lang,
      });
      setTyping(false);
      const summary = payload.summary || {};
      if (summary.summary) addMessage(summary.summary, "bot");
      if (summary.highlights && summary.highlights.length) {
        addListMessage(t.highlightsTitle, summary.highlights, "bot");
      }
      if (summary.actions && summary.actions.length) {
        addListMessage(t.actionsTitle, summary.actions, "bot");
      }
    } catch (err) {
      setTyping(false);
      addMessage(err.message || t.error, "bot");
    }
  };

  const fetchBoutik = async () => {
    const resellerId = ensureReseller();
    if (!resellerId) return;
    setTyping(true);
    try {
      const payload = await postJson("/ai/smart-suggestions", {
        resellerId,
        language: lang,
      });
      setTyping(false);
      if (payload.suggestions && payload.suggestions.length) {
        addListMessage(t.boutikTitle, payload.suggestions, "bot");
      }
      if (payload.risks && payload.risks.length) {
        addListMessage(t.risksTitle, payload.risks, "bot");
      }
    } catch (err) {
      setTyping(false);
      addMessage(err.message || t.error, "bot");
    }
  };

  const fetchSupport = async () => {
    addMessage(t.supportPrompt, "bot");
  };

  const onSend = () => {
    const text = (textarea.value || "").trim();
    if (!text) return;
    addMessage(text, "user");
    textarea.value = "";
    textarea.style.height = "auto";
    sendChat(text);
  };

  fab.addEventListener("click", () => {
    root.classList.toggle("open");
    if (root.classList.contains("open") && messages.childElementCount === 0) {
      addMessage(formatText(t.greet), "bot");
      if (!autoInsightsDone && getResellerId()) {
        autoInsightsDone = true;
        fetchSummary().then(() => fetchBoutik());
      }
    }
  });

  closeBtn.addEventListener("click", () => root.classList.remove("open"));

  sendBtn.addEventListener("click", onSend);
  textarea.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      onSend();
    }
  });
  textarea.addEventListener("input", () => {
    textarea.style.height = "auto";
    textarea.style.height = Math.min(textarea.scrollHeight, 120) + "px";
  });

  actionButtons.forEach((btn) => {
    btn.addEventListener("click", () => {
      const action = btn.getAttribute("data-action");
      if (action === "summary") fetchSummary();
      if (action === "boutik") fetchBoutik();
      if (action === "help") fetchSupport();
    });
  });

  const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SpeechRecognition) {
    micBtn.setAttribute("disabled", "disabled");
  } else {
    const recognizer = new SpeechRecognition();
    recognizer.lang = lang === "ht" ? "fr-FR" : lang === "en" ? "en-US" : "fr-FR";
    recognizer.interimResults = false;
    recognizer.maxAlternatives = 1;

    micBtn.addEventListener("click", () => {
      try {
        setTyping(true);
        typingEl.textContent = t.listening;
        recognizer.start();
      } catch {}
    });

    recognizer.onresult = async (event) => {
      const transcript = event?.results?.[0]?.[0]?.transcript;
      setTyping(false);
      if (!transcript) return;
      addMessage(transcript, "user");
      try {
        const payload = await postJson("/ai/voice-command", {
          text: transcript,
          language: lang,
          resellerId: getResellerId() || undefined,
        });
        if (payload.response) addMessage(payload.response, "bot");
      } catch (err) {
        addMessage(err.message || t.error, "bot");
      }
    };

    recognizer.onerror = () => {
      setTyping(false);
      addMessage(t.error, "bot");
    };
  }
})();
