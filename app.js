/* AI 비서실 대시보드
 *
 * - Google 로그인(GIS)으로 받은 ID 토큰을 릴레이에 보내 24시간 세션 토큰을 받고,
 *   그 토큰은 sessionStorage에만 둡니다.
 * - 401이 오면 즉시 로그아웃 화면으로 돌아갑니다.
 * - 비밀값은 이 파일에도, config.js에도 없습니다. (클라이언트 ID·릴레이 주소만)
 */
(() => {
  "use strict";

  const CFG = window.AI_OFFICE_CONFIG || {};
  const RELAY = String(CFG.RELAY_URL || "").trim().replace(/\/+$/, "");
  const CLIENT_ID = String(CFG.GOOGLE_CLIENT_ID || "").trim();

  const PLACEHOLDER_RE = /YOUR[-_]|EXAMPLE\.com|placeholder/i;
  const POLL_DESK_MS = 25000;
  const POLL_ROOM_MS = 28000;

  const KEY = {
    session: "ai_office_session",
    email: "ai_office_email",
    mode: "ai_office_mode",
    turns: "ai_office_meeting_turns",
  };

  const TURN_HINTS = {
    4: "뮤즈가 먼저 말하고 피클AI가 마무리해요 · 약 10분",
    6: "뮤즈로 시작해 피클AI로 끝나요 · 약 15분",
    8: "8번 번갈아 말해요 · 약 20분",
  };

  const MEETING_HEADER = /^\s*\[자동 회의\s*(\d+)\s*\/\s*(\d+)\]\s*주제\s*:\s*([\s\S]*)$/;

  const el = (id) => document.getElementById(id);

  class ApiError extends Error {
    constructor(message, status) {
      super(message);
      this.status = status;
    }
  }

  const state = {
    session: null,
    email: "",
    tab: "desk",
    deskTarget: "pickle",
    deskItems: [],
    ackedDesk: new Set(),
    roomItems: [],
    hidden: new Set(),
    mode: "single",
    turns: 4,
    deskTimer: null,
    roomTimer: null,
    busyDesk: false,
    busyRoom: false,
    toastTimer: null,
  };

  /* ── 공통 ─────────────────────────────────────────────── */

  function show(node) { node.hidden = false; }
  function hide(node) { node.hidden = true; }

  function clock(iso) {
    if (!iso) return "";
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return "";
    const sameDay = date.toDateString() === new Date().toDateString();
    const time = date.toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit" });
    if (sameDay) return time;
    return `${date.getMonth() + 1}/${date.getDate()} ${time}`;
  }

  function toast(message) {
    const node = el("toast");
    node.textContent = message;
    show(node);
    clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(() => hide(node), 3200);
  }

  function speakerOf(source) {
    if (source === "pickle") return { key: "pickle", label: "피클AI" };
    return { key: "muse", label: "메타 뮤즈" };
  }

  function displayQuestion(message) {
    const text = String(message || "");
    const match = text.match(MEETING_HEADER);
    if (!match) return text;
    const topic = match[3].split("\n")[0].trim();
    return topic || text;
  }

  function configReady() {
    return (
      Boolean(RELAY) &&
      Boolean(CLIENT_ID) &&
      !PLACEHOLDER_RE.test(RELAY) &&
      !PLACEHOLDER_RE.test(CLIENT_ID)
    );
  }

  /* ── API ──────────────────────────────────────────────── */

  async function api(path, options = {}) {
    const { method = "GET", body, auth = true, on401 = "logout" } = options;
    const headers = { Accept: "application/json" };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    if (auth && state.session) headers.Authorization = `Bearer ${state.session}`;

    let response;
    try {
      response = await fetch(RELAY + path, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        cache: "no-store",
      });
    } catch (err) {
      throw new ApiError("릴레이에 연결하지 못했어요. 주소와 네트워크를 확인해 주세요.", 0);
    }

    let data = {};
    try { data = await response.json(); } catch (err) { data = {}; }

    if (response.status === 401) {
      if (on401 === "logout") logout("세션이 끝났어요. 다시 로그인해 주세요.");
      throw new ApiError(data.detail || "로그인이 필요해요", 401);
    }
    if (response.status === 403) {
      throw new ApiError("이 계정은 허용 목록에 없어요.", 403);
    }
    if (response.status === 429) {
      const wait = response.headers.get("Retry-After") || "60";
      throw new ApiError(`요청이 잠깐 막혔어요. ${wait}초 뒤에 다시 시도해 주세요.`, 429);
    }
    if (!response.ok) {
      const detail = typeof data.detail === "string" ? data.detail : "";
      throw new ApiError(detail || `요청이 실패했어요 (${response.status})`, response.status);
    }
    return data;
  }

  /* ── 로그인 ───────────────────────────────────────────── */

  function loadGoogleScript() {
    return new Promise((resolve, reject) => {
      let tries = 0;
      (function wait() {
        if (window.google && window.google.accounts && window.google.accounts.id) return resolve();
        if (++tries > 80) return reject(new Error("google script"));
        setTimeout(wait, 150);
      })();
    });
  }

  async function initGoogleButton() {
    const slot = el("google-button");
    slot.textContent = "";
    try {
      await loadGoogleScript();
    } catch (err) {
      showLoginError("Google 로그인 스크립트를 불러오지 못했어요. 네트워크나 차단 설정을 확인해 주세요.");
      return;
    }
    window.google.accounts.id.initialize({
      client_id: CLIENT_ID,
      callback: onGoogleCredential,
      ux_mode: "popup",
      auto_select: false,
      cancel_on_tap_outside: true,
    });
    window.google.accounts.id.renderButton(slot, {
      type: "standard",
      theme: "filled_black",
      size: "large",
      shape: "pill",
      text: "signin_with",
      logo_alignment: "left",
      locale: "ko",
      width: 280,
    });
  }

  async function onGoogleCredential(response) {
    if (!response || !response.credential) {
      showLoginError("구글 로그인 응답을 받지 못했어요. 다시 눌러 주세요.");
      return;
    }
    hide(el("login-error"));
    try {
      const data = await api("/api/auth/google", {
        method: "POST",
        body: { credential: response.credential },
        auth: false,
        on401: "throw",
      });
      state.session = data.session_token;
      state.email = data.email || "";
      sessionStorage.setItem(KEY.session, state.session);
      sessionStorage.setItem(KEY.email, state.email);
      enterApp();
    } catch (err) {
      if (err.status === 403) {
        showLoginError("이 계정은 허용 목록(ALLOWED_EMAILS)에 없어요.");
      } else if (err.status === 503) {
        showLoginError("릴레이에 구글 로그인 설정이 아직 없어요. (GOOGLE_CLIENT_ID·ALLOWED_EMAILS)");
      } else {
        showLoginError(err.message || "로그인하지 못했어요.");
      }
    }
  }

  function showLoginError(message) {
    const node = el("login-error");
    node.textContent = message;
    show(node);
  }

  function showLogin(message) {
    stopTimers();
    hide(el("app-screen"));
    show(el("login-screen"));
    el("login-error").hidden = true;
    if (message) showLoginError(message);
    if (configReady()) {
      hide(el("config-warning"));
      initGoogleButton();
    } else {
      show(el("config-warning"));
    }
  }

  function logout(reason) {
    state.session = null;
    state.email = "";
    state.deskItems = [];
    state.roomItems = [];
    state.hidden.clear();
    state.ackedDesk.clear();
    sessionStorage.removeItem(KEY.session);
    sessionStorage.removeItem(KEY.email);
    try { window.google && window.google.accounts.id.disableAutoSelect(); } catch (err) { /* noop */ }
    showLogin(reason || "");
  }

  /* ── 앱 ──────────────────────────────────────────────── */

  function enterApp() {
    hide(el("login-screen"));
    show(el("app-screen"));
    el("who").textContent = state.email || "";
    applyModeUI();
    switchTab(state.tab);
  }

  function stopTimers() {
    clearInterval(state.deskTimer);
    clearInterval(state.roomTimer);
    state.deskTimer = null;
    state.roomTimer = null;
  }

  function startTimers() {
    stopTimers();
    if (!state.session) return;
    if (state.tab === "desk") {
      loadDesk();
      state.deskTimer = setInterval(loadDesk, POLL_DESK_MS);
    } else {
      loadRoom();
      state.roomTimer = setInterval(loadRoom, POLL_ROOM_MS);
    }
  }

  function switchTab(tab) {
    state.tab = tab;
    document.querySelectorAll(".tab").forEach((button) => {
      const on = button.dataset.tab === tab;
      button.classList.toggle("is-active", on);
      button.setAttribute("aria-selected", on ? "true" : "false");
    });
    el("tab-desk").hidden = tab !== "desk";
    el("tab-room").hidden = tab !== "room";
    startTimers();
  }

  /* ── 비서실 지시 ───────────────────────────────────────── */

  async function loadDesk() {
    if (document.hidden || !state.session) return;
    try {
      const [pending, replies] = await Promise.all([
        api("/api/muse-chat/pending?limit=50"),
        api("/api/muse-chat/replies?limit=50"),
      ]);
      const singles = (items) => (items || []).filter((item) => !item.meeting_id);
      const byId = new Map();
      singles(pending.items).forEach((item) => byId.set(item.id, item));
      singles(replies.items).forEach((item) => byId.set(item.id, item));
      state.deskItems = [...byId.values()]
        .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))
        .slice(0, 40);
      renderDesk();
      el("desk-sync").textContent = `마지막 확인 ${clock(new Date().toISOString())}`;
      ackDesk();
    } catch (err) {
      if (err.status !== 401) {
        el("desk-sync").textContent = "확인 실패";
        toast(err.message);
      }
    }
  }

  async function ackDesk() {
    const ids = state.deskItems
      .filter((item) => item.status === "done" && !item.acked && !state.ackedDesk.has(item.id))
      .map((item) => item.id);
    if (!ids.length) return;
    ids.forEach((id) => state.ackedDesk.add(id));
    try {
      await api("/api/muse-chat/ack", { method: "POST", body: { ids } });
    } catch (err) {
      ids.forEach((id) => state.ackedDesk.delete(id));
    }
  }

  function renderDesk() {
    const list = el("desk-list");
    list.textContent = "";
    if (!state.deskItems.length) {
      const empty = document.createElement("p");
      empty.className = "empty";
      empty.textContent = "아직 지시가 없어요.";
      const sub = document.createElement("span");
      sub.textContent = "위에 한 줄 적어 보내면 답이 여기에 쌓여요.";
      empty.appendChild(document.createElement("br"));
      empty.appendChild(sub);
      list.appendChild(empty);
      return;
    }

    state.deskItems.forEach((item) => {
      const card = document.createElement("article");
      card.className = "desk-item";

      const head = document.createElement("div");
      head.className = "desk-item-head";

      const speaker = speakerOf(item.source);
      const target = document.createElement("span");
      target.className = `desk-target ${speaker.key}`;
      target.textContent = speaker.label;

      const time = document.createElement("span");
      time.className = "desk-time";
      time.textContent = clock(item.status === "done" ? item.replied_at : item.created_at);

      head.append(target, time);
      card.appendChild(head);

      const question = document.createElement("p");
      question.className = "desk-q";
      question.textContent = displayQuestion(item.message);
      card.appendChild(question);

      if (item.reply) {
        const answer = document.createElement("p");
        answer.className = "desk-a";
        answer.textContent = item.reply;
        card.appendChild(answer);
      } else {
        card.appendChild(waitingNode(speaker.label));
      }

      list.appendChild(card);
    });
  }

  function waitingNode(label) {
    const wrap = document.createElement("p");
    wrap.className = "waiting";
    for (let i = 0; i < 3; i += 1) {
      const dot = document.createElement("span");
      dot.className = "dot";
      wrap.appendChild(dot);
    }
    const text = document.createElement("span");
    text.textContent = `${label} 답변을 기다려요`;
    wrap.appendChild(text);
    return wrap;
  }

  /* ── 에이전트 채팅방 ───────────────────────────────────── */

  async function loadRoom(forceScroll = false) {
    if (document.hidden || !state.session) return;
    try {
      const feed = await api("/api/agent-chat/feed?limit=200");
      state.roomItems = feed.items || [];
      renderChat(forceScroll);
      el("room-sync").textContent = `마지막 동기화 ${clock(new Date().toISOString())}`;
      ackRoom();
    } catch (err) {
      if (err.status !== 401) {
        el("room-sync").textContent = "동기화 실패";
        toast(err.message);
      }
    }
  }

  async function ackRoom() {
    const chat = el("chat");
    const ids = [...chat.querySelectorAll("[data-ack-id]")]
      .map((node) => node.dataset.ackId)
      .filter(Boolean);
    if (!ids.length) return;
    chat.querySelectorAll("[data-ack-id]").forEach((node) => node.removeAttribute("data-ack-id"));
    try {
      await api("/api/muse-chat/ack", { method: "POST", body: { ids } });
    } catch (err) { /* 다음 동기화에서 다시 시도 */ }
  }

  function chipNode(text, mine) {
    const chip = document.createElement("span");
    chip.className = "chip" + (mine ? " on-me" : "");
    chip.textContent = text;
    return chip;
  }

  function avatarNode(key) {
    const avatar = document.createElement("div");
    avatar.className = `avatar ${key}`;
    avatar.textContent = key === "pickle" ? "피" : "뮤";
    avatar.setAttribute("aria-hidden", "true");
    return avatar;
  }

  function bubbleRow({ mine, key, name, text, iso, chip }) {
    const row = document.createElement("div");
    row.className = `msg ${mine ? "right me" : key}`;

    if (!mine) row.appendChild(avatarNode(key));

    const body = document.createElement("div");
    body.className = "msg-body";

    if (!mine || chip) {
      const head = document.createElement("p");
      head.className = "name";
      if (!mine) {
        const label = document.createElement("span");
        label.textContent = name;
        head.appendChild(label);
      }
      if (chip) head.appendChild(chipNode(chip, mine));
      body.appendChild(head);
    }

    const bubble = document.createElement("div");
    bubble.className = "bubble";
    bubble.textContent = text;
    body.appendChild(bubble);

    if (iso) {
      const time = document.createElement("span");
      time.className = "time";
      time.textContent = clock(iso);
      body.appendChild(time);
    }

    row.appendChild(body);
    return row;
  }

  function waitLine(label) {
    const line = document.createElement("div");
    line.className = "wait-line";
    for (let i = 0; i < 3; i += 1) {
      const dot = document.createElement("span");
      dot.className = "dot";
      line.appendChild(dot);
    }
    const text = document.createElement("span");
    text.textContent = "다음 답변을 기다려요";
    line.appendChild(text);
    if (label) {
      const who = document.createElement("span");
      who.className = "who";
      who.textContent = `· ${label}`;
      line.appendChild(who);
    }
    return line;
  }

  function relayBadge(turn, total, speaker, status) {
    const badge = document.createElement("div");
    badge.className = "relay-badge" + (status === "done" ? " done" : "");
    const where = status === "pending" ? `${speaker.label}에게 전달 중` : `${speaker.label} 답변`;
    badge.textContent = `🤝 회의 ${turn}/${total} · ${where}`;
    return badge;
  }

  function renderChat(forceScroll = false) {
    const chat = el("chat");
    const nearBottom = chat.scrollHeight - chat.scrollTop - chat.clientHeight < 100;
    chat.textContent = "";

    if (!state.roomItems.length) {
      const empty = document.createElement("p");
      empty.className = "empty";
      empty.textContent = "아직 대화가 없어요.";
      const sub = document.createElement("span");
      sub.textContent = "아래에서 1회 질문을 보내거나 자동 회의를 시작해 보세요.";
      empty.appendChild(document.createElement("br"));
      empty.appendChild(sub);
      chat.appendChild(empty);
      updateTidyButtons();
      return;
    }

    let shownCount = 0;
    state.roomItems.forEach((item) => {
      if (state.hidden.has(item.id)) return;
      shownCount += 1;

      const meeting = Boolean(item.meeting_id);
      const turn = Number(item.turn_index || 0);
      const total = Number(item.max_turns || 0);
      const speaker = speakerOf(item.source);
      const mine = !meeting || turn === 1;

      if (mine) {
        chat.appendChild(
          bubbleRow({
            mine: true,
            text: displayQuestion(item.message),
            iso: item.created_at,
            chip: meeting && total ? `회의 1/${total}` : "",
          })
        );
      } else {
        chat.appendChild(relayBadge(turn, total, speaker, item.status));
      }

      if (item.reply) {
        chat.appendChild(
          bubbleRow({
            mine: false,
            key: speaker.key,
            name: speaker.label,
            text: item.reply,
            iso: item.replied_at,
            chip: meeting && total ? `${turn}/${total}` : "",
          })
        );
      }

      if (item.status === "pending") {
        chat.appendChild(waitLine(speaker.label));
      } else if (meeting && total && turn === total) {
        const end = document.createElement("div");
        end.className = "end-line";
        end.textContent = `회의가 끝났어요 · ${total}/${total}`;
        chat.appendChild(end);
      }

      if (item.status === "done" && !item.acked) {
        const last = chat.lastElementChild;
        if (last) last.dataset.ackId = item.id;
      }
    });

    const hiddenCount = state.roomItems.length - shownCount;
    if (hiddenCount > 0) {
      const note = document.createElement("div");
      note.className = "tidy-note";
      note.textContent = `정리한 메시지 ${hiddenCount}개 · 되돌리기로 다시 볼 수 있어요`;
      chat.prepend(note);
    }

    updateTidyButtons();

    if (forceScroll || nearBottom) {
      chat.scrollTop = chat.scrollHeight;
    }
  }

  function updateTidyButtons() {
    const hasDone = state.roomItems.some((item) => item.status === "done");
    el("tidy").disabled = !hasDone;
    el("untidy").disabled = state.hidden.size === 0;
  }

  function tidyRoom() {
    const done = state.roomItems.filter((item) => item.status === "done");
    if (!done.length) {
      toast("정리할 완료 메시지가 없어요");
      return;
    }
    state.hidden = new Set(done.map((item) => item.id));
    renderChat();
  }

  function untidyRoom() {
    state.hidden.clear();
    renderChat();
  }

  /* ── 보내기 ───────────────────────────────────────────── */

  async function sendDesk() {
    const input = el("desk-input");
    const text = input.value.trim();
    if (!text || state.busyDesk) return;
    state.busyDesk = true;
    el("desk-send").disabled = true;
    try {
      await api("/api/muse-chat/send", {
        method: "POST",
        body: { message: text, target: state.deskTarget, meeting_turns: 1 },
      });
      input.value = "";
      toast(state.deskTarget === "pickle" ? "피클AI에게 전달했어요" : "메타 뮤즈에게 전달했어요");
      await loadDesk();
    } catch (err) {
      if (err.status !== 401) toast(err.message);
    } finally {
      state.busyDesk = false;
      el("desk-send").disabled = false;
    }
  }

  async function sendRoom() {
    const input = el("room-input");
    const text = input.value.trim();
    if (!text || state.busyRoom) return;
    state.busyRoom = true;
    el("room-send").disabled = true;

    const payload = { message: text, meeting_turns: 1, target: "pickle" };
    if (state.mode === "meeting") {
      payload.meeting_turns = state.turns;
      payload.target = "muse";
    }

    try {
      await api("/api/muse-chat/send", { method: "POST", body: payload });
      input.value = "";
      autoGrow(input);
      toast(
        state.mode === "meeting"
          ? `자동 회의를 시작했어요 · ${state.turns}턴`
          : "피클AI에게 질문을 보냈어요"
      );
      await loadRoom(true);
    } catch (err) {
      if (err.status !== 401) toast(err.message);
    } finally {
      state.busyRoom = false;
      el("room-send").disabled = false;
    }
  }

  /* ── 모드 · 턴 ────────────────────────────────────────── */

  function applyModeUI() {
    document.querySelectorAll(".mode").forEach((button) => {
      const on = button.dataset.mode === state.mode;
      button.classList.toggle("is-active", on);
      button.setAttribute("aria-checked", on ? "true" : "false");
    });

    el("pill-row").hidden = state.mode !== "meeting";

    document.querySelectorAll(".pill").forEach((button) => {
      const on = Number(button.dataset.turns) === state.turns;
      button.classList.toggle("is-active", on);
      button.setAttribute("aria-checked", on ? "true" : "false");
    });

    const hint = el("mode-hint");
    const input = el("room-input");
    if (state.mode === "meeting") {
      hint.textContent = `${state.turns}턴 회의 · ${TURN_HINTS[state.turns] || ""}`;
      input.placeholder = "회의 주제를 한 줄로 적어 주세요";
    } else {
      hint.textContent = "1회 질문은 피클AI가 한 번 답해요. 여러 번 주고받으려면 자동 회의를 켜세요.";
      input.placeholder = "피클AI에게 한 번 물어볼 내용";
    }
  }

  function setMode(mode) {
    state.mode = mode;
    sessionStorage.setItem(KEY.mode, mode);
    applyModeUI();
  }

  function setTurns(turns) {
    state.turns = turns;
    sessionStorage.setItem(KEY.turns, String(turns));
    applyModeUI();
  }

  /* ── 입력창 ───────────────────────────────────────────── */

  function autoGrow(textarea) {
    textarea.style.height = "auto";
    textarea.style.height = `${Math.min(textarea.scrollHeight, 120)}px`;
  }

  const isTouch = window.matchMedia("(pointer: coarse)").matches;

  /* ── 이벤트 ───────────────────────────────────────────── */

  function bind() {
    document.querySelectorAll(".tab").forEach((button) => {
      button.addEventListener("click", () => switchTab(button.dataset.tab));
    });

    el("logout").addEventListener("click", () => logout(""));

    document.querySelectorAll("#desk-target .seg").forEach((button) => {
      button.addEventListener("click", () => {
        state.deskTarget = button.dataset.target;
        document.querySelectorAll("#desk-target .seg").forEach((other) => {
          const on = other === button;
          other.classList.toggle("is-active", on);
          other.setAttribute("aria-checked", on ? "true" : "false");
        });
      });
    });

    el("desk-send").addEventListener("click", sendDesk);
    el("desk-input").addEventListener("input", (event) => autoGrow(event.target));
    el("desk-input").addEventListener("keydown", (event) => {
      // 한글 IME 조합 중의 엔터는 글자 확정 키다 — 보내지 않는다.
      if (event.isComposing || event.keyCode === 229) return;
      if (event.key === "Enter" && !event.shiftKey && !isTouch) {
        event.preventDefault();
        sendDesk();
      }
    });

    document.querySelectorAll(".mode").forEach((button) => {
      button.addEventListener("click", () => setMode(button.dataset.mode));
    });
    document.querySelectorAll(".pill").forEach((button) => {
      button.addEventListener("click", () => setTurns(Number(button.dataset.turns)));
    });

    el("room-send").addEventListener("click", sendRoom);
    el("room-input").addEventListener("input", (event) => autoGrow(event.target));
    el("room-input").addEventListener("keydown", (event) => {
      // 한글 IME 조합 중의 엔터는 글자 확정 키다 — 보내지 않는다.
      if (event.isComposing || event.keyCode === 229) return;
      if (event.key === "Enter" && !event.shiftKey && !isTouch) {
        event.preventDefault();
        sendRoom();
      }
    });

    el("tidy").addEventListener("click", tidyRoom);
    el("untidy").addEventListener("click", untidyRoom);

    document.addEventListener("visibilitychange", () => {
      if (!document.hidden && state.session) {
        if (state.tab === "desk") loadDesk();
        else loadRoom();
      }
    });
  }

  /* ── 시작 ─────────────────────────────────────────────── */

  async function boot() {
    bind();

    state.mode = sessionStorage.getItem(KEY.mode) === "meeting" ? "meeting" : "single";
    const savedTurns = Number(sessionStorage.getItem(KEY.turns));
    state.turns = [4, 6, 8].includes(savedTurns) ? savedTurns : 4;
    applyModeUI();

    if (!configReady()) {
      showLogin("");
      return;
    }

    const savedSession = sessionStorage.getItem(KEY.session);
    state.email = sessionStorage.getItem(KEY.email) || "";

    if (savedSession) {
      state.session = savedSession;
      try {
        const me = await api("/api/auth/me");
        state.email = me.email || state.email;
        enterApp();
        return;
      } catch (err) {
        if (err.status !== 401) showLogin(err.message);
        return;
      }
    }

    showLogin("");
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})();
