/* 주간 스터디 · 7개 직무 토론방 + 🧬 관심 분야 방
 *
 * - 기존 대시보드와 같은 Google 로그인(GIS) → 릴레이 24시간 세션 토큰.
 * - 방 목록·브리프·대화는 릴레이(/api/study/*)가 들고 있고, 제미나이 호출도
 *   릴레이가 대신합니다. 비밀값은 이 파일에도 config.js에도 없습니다.
 */
(() => {
  "use strict";

  const CFG = window.AI_OFFICE_CONFIG || {};
  const RELAY = String(CFG.RELAY_URL || "").trim().replace(/\/+$/, "");
  const CLIENT_ID = String(CFG.GOOGLE_CLIENT_ID || "").trim();
  const PLACEHOLDER_RE = /YOUR[-_]|EXAMPLE\.com|placeholder/i;

  const KEY = { session: "ai_office_session", email: "ai_office_email", brief: "ai_office_study_brief" };
  const ROOM_LABEL = {
    ra_case: "RA 사례", ra_project: "RA 프로젝트", pv_kb: "PV 지식", pv_project: "PV 프로젝트",
    bd_case: "BD 케이스", msl_kb: "MSL 지식", msl_project: "MSL 프로젝트",
    focus_research: "🧬 관심 분야",
  };
  const FOCUS_ROOM = "focus_research";

  const el = (id) => document.getElementById(id);

  class ApiError extends Error {
    constructor(message, status) { super(message); this.status = status; }
  }

  const state = {
    session: null,
    email: "",
    week: "",
    weeks: [],
    rooms: [],
    room: null,
    roomId: "",
    busy: false,
    briefOpen: false,
    toastTimer: null,
    focusBusy: false,
  };

  /* ── 공통 ─────────────────────────────────────────────── */

  function show(node) { node.hidden = false; }
  function hide(node) { node.hidden = true; }
  function escapeHtml(text) {
    return String(text == null ? "" : text)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }
  function toast(message) {
    const node = el("toast");
    node.textContent = message;
    show(node);
    clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(() => hide(node), 3200);
  }
  function clock(iso) {
    if (!iso) return "";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "";
    return d.toLocaleString("ko-KR", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
  }
  function configReady() {
    return RELAY && CLIENT_ID && !PLACEHOLDER_RE.test(RELAY) && !PLACEHOLDER_RE.test(CLIENT_ID);
  }

  async function api(path, { method = "GET", body = null, auth = true } = {}) {
    const headers = { "Content-Type": "application/json" };
    if (auth && state.session) headers.Authorization = `Bearer ${state.session}`;
    const response = await fetch(`${RELAY}${path}`, {
      method, headers, body: body ? JSON.stringify(body) : null,
    });
    let data = {};
    try { data = await response.json(); } catch (err) { data = {}; }
    if (response.status === 401 && auth) { logout("로그인이 만료됐어요. 다시 로그인해 주세요."); throw new ApiError("unauthorized", 401); }
    if (!response.ok) {
      const detail = typeof data.detail === "string" ? data.detail : "";
      throw new ApiError(detail || `요청이 실패했어요 (${response.status})`, response.status);
    }
    return data;
  }

  /* ── 아주 작은 마크다운 렌더 (브리프용) ────────────────── */

  function renderMd(md) {
    const lines = String(md || "").split("\n");
    const out = [];
    let list = null;
    const inline = (text) => escapeHtml(text)
      .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
      .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g,
               '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
    const closeList = () => { if (list) { out.push(`</${list}>`); list = null; } };
    for (const raw of lines) {
      const line = raw.replace(/\s+$/, "");
      if (!line.trim()) { closeList(); continue; }
      const heading = line.match(/^(#{1,4})\s+(.*)$/);
      if (heading) {
        closeList();
        const level = Math.min(4, heading[1].length + 1);
        out.push(`<h${level}>${inline(heading[2])}</h${level}>`);
        continue;
      }
      const bullet = line.match(/^\s*[-*]\s+(.*)$/);
      if (bullet) {
        if (list !== "ul") { closeList(); out.push("<ul>"); list = "ul"; }
        out.push(`<li>${inline(bullet[1])}</li>`);
        continue;
      }
      const ordered = line.match(/^\s*\d+[.)]\s+(.*)$/);
      if (ordered) {
        if (list !== "ol") { closeList(); out.push("<ol>"); list = "ol"; }
        out.push(`<li>${inline(ordered[1])}</li>`);
        continue;
      }
      closeList();
      out.push(`<p>${inline(line)}</p>`);
    }
    closeList();
    return out.join("");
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
    try { await loadGoogleScript(); }
    catch (err) { showLoginError("Google 로그인 스크립트를 불러오지 못했어요."); return; }
    window.google.accounts.id.initialize({
      client_id: CLIENT_ID, callback: onGoogleCredential, ux_mode: "popup",
      auto_select: false, cancel_on_tap_outside: true,
    });
    window.google.accounts.id.renderButton(slot, {
      type: "standard", theme: "filled_black", size: "large", shape: "pill",
      text: "signin_with", logo_alignment: "left", locale: "ko", width: 280,
    });
  }

  async function onGoogleCredential(response) {
    if (!response || !response.credential) { showLoginError("구글 로그인 응답을 받지 못했어요."); return; }
    hide(el("login-error"));
    try {
      const data = await api("/api/auth/google", { method: "POST", body: { credential: response.credential }, auth: false });
      state.session = data.session_token;
      state.email = data.email || "";
      sessionStorage.setItem(KEY.session, state.session);
      sessionStorage.setItem(KEY.email, state.email);
      enterApp();
    } catch (err) {
      if (err.status === 403) showLoginError("이 계정은 허용 목록에 없어요.");
      else if (err.status === 503) showLoginError("릴레이에 구글 로그인 설정이 아직 없어요.");
      else showLoginError(err.message || "로그인하지 못했어요.");
    }
  }

  function showLoginError(message) { const node = el("login-error"); node.textContent = message; show(node); }

  function showLogin(message) {
    hide(el("app-screen"));
    show(el("login-screen"));
    el("login-error").hidden = true;
    if (message) showLoginError(message);
    if (configReady()) { hide(el("config-warning")); initGoogleButton(); }
    else show(el("config-warning"));
  }

  function logout(reason) {
    state.session = null; state.email = ""; state.rooms = []; state.room = null;
    sessionStorage.removeItem(KEY.session);
    sessionStorage.removeItem(KEY.email);
    try { window.google && window.google.accounts.id.disableAutoSelect(); } catch (err) { /* noop */ }
    showLogin(reason || "");
  }

  /* ── 방 ──────────────────────────────────────────────── */

  function enterApp() {
    hide(el("login-screen"));
    show(el("app-screen"));
    el("who").textContent = state.email || "";
    loadRooms();
  }

  async function loadRooms(week) {
    try {
      const query = week ? `?week=${encodeURIComponent(week)}` : "";
      const data = await api(`/api/study/rooms${query}`);
      state.weeks = data.weeks || [];
      state.week = data.week || "";
      state.rooms = data.rooms || [];
      renderWeeks();
      renderTabs();
      const keep = state.rooms.find((r) => r.room_id === state.roomId);
      if (keep) openRoom(keep.room_id);
      else if (state.rooms.length) openRoom(state.rooms[0].room_id);
      else showEmpty();
    } catch (err) {
      if (err.status !== 401) {
        showEmpty("방 목록을 불러오지 못했어요", err.message || "");
      }
    }
  }

  function renderWeeks() {
    const select = el("week-select");
    select.textContent = "";
    const weeks = state.weeks.length ? state.weeks : [state.week || "이번 주"];
    weeks.forEach((week) => {
      const option = document.createElement("option");
      option.value = week;
      option.textContent = week.replace("-W", "년 ") + "주차";
      if (week === state.week) option.selected = true;
      select.appendChild(option);
    });
    el("week-note").textContent = state.week
      ? `이번 주 방 ${state.rooms.length}개 · 금 21:00 오픈 · 일 24:00 자동 발행`
      : "아직 열린 주차가 없습니다";
  }

  function renderTabs() {
    const nav = el("room-tabs");
    nav.textContent = "";
    state.rooms.forEach((room) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = `room-tab${room.room_id === state.roomId ? " is-active" : ""}`;
      button.setAttribute("role", "tab");
      button.setAttribute("aria-selected", room.room_id === state.roomId ? "true" : "false");
      const label = ROOM_LABEL[room.room_id] || room.title || room.room_id;
      const done = room.published ? " · 발행됨" : room.publish_requested ? " · 발행 대기" : "";
      button.innerHTML = `<span class="dot"></span><span>${escapeHtml(label)}</span>` +
        `<span class="count">${room.message_count || 0}${done}</span>`;      button.addEventListener("click", () => openRoom(room.room_id));
      nav.appendChild(button);
    });
  }

  function showEmpty(title, detail) {
    hide(el("room-panel"));
    show(el("empty-panel"));
    if (title) el("empty-title").textContent = title;
    el("empty-detail").textContent = detail || "";
  }

  async function openRoom(roomId) {
    state.roomId = roomId;
    renderTabs();
    if (DEMO) {
      state.room = DEMO_ROOMS.find((r) => r.room_id === roomId) || DEMO_ROOMS[0];
      hide(el("empty-panel"));
      show(el("room-panel"));
      renderRoom();
      return;
    }
    try {
      const data = await api(`/api/study/room?week=${encodeURIComponent(state.week)}&room_id=${encodeURIComponent(roomId)}`);
      state.room = data.room;
      hide(el("empty-panel"));
      show(el("room-panel"));
      renderRoom();
    } catch (err) {
      if (err.status !== 401) showEmpty("방을 열지 못했어요", err.message || "");
    }
  }

  function renderRoom() {
    const room = state.room || {};
    const head = el("room-head");
    const isFocus = room.room_id === FOCUS_ROOM;
    const label = ROOM_LABEL[room.room_id] || room.title || "";
    const status = isFocus
      ? (room.published
        ? `<span class="pill ok">노션에 저장함${room.published_at ? " · " + clock(room.published_at) : ""}</span>`
        : '<span class="pill ok">PubMed · 노션 리서치 트래커</span>')
      : room.published
        ? `<span class="pill ok">노션 발행 완료${room.published_at ? " · " + clock(room.published_at) : ""}</span>`
        : room.publish_requested
          ? '<span class="pill warn">발행 요청됨 · 다음 실행에서 기록</span>'
          : '<span class="pill">일요일 24:00 자동 발행</span>';
    const publishBtn = isFocus
      ? `<button id="focus-open" class="btn-focus" type="button">🔍 최신 동향 찾아 DB 추가</button>
         <button id="focus-save" class="btn-ghost-focus" type="button">🗒 대화 요약 저장</button>`
      : room.published
        ? `<a class="btn-publish is-done" href="${escapeHtml((room.published.ko && room.published.ko.url) || (room.published.en && room.published.en.url) || "#")}" target="_blank" rel="noopener noreferrer">노션에서 보기</a>`
        : `<button id="publish" class="btn-publish" type="button"${room.publish_requested ? " disabled" : ""}>노션에 리포트 발행</button>`;
    head.innerHTML = `
      <div>
        <h2 class="room-title">${escapeHtml(label)}</h2>
        <div class="room-meta">
          <span class="pill week-only">${escapeHtml(room.week || state.week)}</span>
          ${status}
        </div>
      </div>
      <div class="room-meta">
        ${publishBtn}
        <button id="reload" class="ghost" type="button">새로고침</button>
      </div>`;

    const brief = el("brief-body");
    const issues = (room.issues || []).map((issue) => {
      const text = escapeHtml((issue.title || "").slice(0, 90));
      return issue.url
        ? `<a href="${escapeHtml(issue.url)}" target="_blank" rel="noopener noreferrer">${text}</a>`
        : `<span class="pill">${text}</span>`;
    }).join("");
    brief.innerHTML = `
      ${renderMd(room.brief_md || "이번 주 브리프가 아직 없습니다.")}
      ${room.opening_question ? `<div class="q">${escapeHtml(room.opening_question)}</div>` : ""}
      ${issues ? `<div class="issues">${issues}</div>` : ""}`;

    // 접힌 상태에서도 첫 질문(또는 이슈 수)은 한 줄로 보이게.
    const question = String(room.opening_question || "").trim();
    const issueCount = (room.issues || []).length;
    el("brief-peek").textContent = question
      ? `Q. ${question}`
      : (issueCount ? `핵심 이슈 ${issueCount}개` : "");
    applyBriefOpen();

    renderChat(room.messages || []);
    const publish = el("publish");
    if (publish) publish.addEventListener("click", requestPublish);
    const focusOpen = el("focus-open");
    if (focusOpen) focusOpen.addEventListener("click", openFocusSheet);
    const focusSave = el("focus-save");
    if (focusSave) focusSave.addEventListener("click", saveFocusSummary);
    el("reload").addEventListener("click", () => openRoom(state.roomId));
    if (!(room.messages || []).length) el("chat-input").focus();
  }

  /* ── 브리프 접기/펼치기 ──────────────────────────────── */

  function applyBriefOpen(animate) {
    const card = el("brief-card");
    const body = el("brief-body");
    const toggle = el("brief-toggle");
    if (!card || !body || !toggle) return;
    card.dataset.open = state.briefOpen ? "1" : "0";
    body.hidden = !state.briefOpen;
    toggle.setAttribute("aria-expanded", state.briefOpen ? "true" : "false");
    if (animate && !state.briefOpen) scrollBottom();
  }

  function setBriefOpen(open) {
    state.briefOpen = !!open;
    try { sessionStorage.setItem(KEY.brief, state.briefOpen ? "1" : "0"); } catch (err) { /* 사생활 모드 등 */ }
    applyBriefOpen(true);
  }

  function restoreBriefOpen() {
    try { state.briefOpen = sessionStorage.getItem(KEY.brief) === "1"; }
    catch (err) { state.briefOpen = false; }
  }

  function renderChat(messages) {
    const box = el("chat");
    box.textContent = "";
    if (!messages.length) {
      const hint = document.createElement("div");
      hint.className = "msg gemini pending";
      hint.textContent = "아직 대화가 없어요. 위 질문에 답하거나, 궁금한 점을 먼저 던져 보세요.";
      box.appendChild(hint);
    }
    messages.forEach((message) => {
      const node = document.createElement("div");
      node.className = `msg ${message.role === "user" ? "user" : message.role === "db" ? "db" : "gemini"}`;
      const who = document.createElement("span");
      who.className = "who";
      who.textContent = message.role === "user" ? "나" : message.role === "db" ? "노션 리서치 트래커" : "제미나이";
      node.appendChild(who);
      node.appendChild(document.createTextNode(message.text || ""));
      box.appendChild(node);
    });
    keepAtBottom();
  }

  function scrollBottom() {
    const area = el("room-scroll");
    if (area) area.scrollTop = area.scrollHeight;
  }

  /* 대화가 짧아도 스크롤이 바닥에 붙어 있도록 (이미지·폰트 로드 뒤 한 번 더) */
  function keepAtBottom() {
    scrollBottom();
    requestAnimationFrame(scrollBottom);
    setTimeout(scrollBottom, 120);
  }

  function appendMessage(role, text, pending) {
    const box = el("chat");
    const node = document.createElement("div");
    const kind = role === "user" ? "user" : role === "db" ? "db" : "gemini";
    node.className = `msg ${kind}${pending ? " pending" : ""}`;
    const who = document.createElement("span");
    who.className = "who";
    who.textContent = role === "user" ? "나" : role === "db" ? "노션 리서치 트래커" : "제미나이";
    node.appendChild(who);
    node.appendChild(document.createTextNode(text));
    box.appendChild(node);
    keepAtBottom();
    return node;
  }

  async function sendMessage(event) {
    event.preventDefault();
    if (state.busy || !state.room) return;
    const input = el("chat-input");
    const text = input.value.trim();
    if (!text) return;
    const resetHeight = () => { input.style.height = ""; };
    /* 한글 IME: 조합 중에 엔터를 누르면 조합 중이던 마지막 글자가 value에 다시 들어온다.
       보낸 값과 같은 동안은 한 번 더 비워 준다(그 사이 새로 친 글자는 지우지 않는다). */
    const clearInput = () => {
      if (input.value.trim() === text.trim()) {
        input.value = "";
        resetHeight();
      }
    };
    const errorNode = el("chat-error");
    hide(errorNode);
    if (DEMO) {
      input.value = "";
      resetHeight();
      appendMessage("user", text);
      appendMessage("gemini", "미리보기 모드입니다. 실제 제미나이 답변은 로그인 후 이 방에서 이어집니다.", true);
      return;
    }
    state.busy = true;
    el("send").disabled = true;
    input.value = "";
    resetHeight();
    requestAnimationFrame(clearInput);
    setTimeout(clearInput, 0);
    setTimeout(clearInput, 80);
    appendMessage("user", text);
    const placeholder = appendMessage("gemini", "생각 중…", true);
    try {
      const data = await api("/api/study/chat", {
        method: "POST",
        body: { week: state.week, room_id: state.roomId, message: text },
      });
      placeholder.remove();
      appendMessage("gemini", data.reply);
      state.room.message_count = (state.room.message_count || 0) + 2;
      renderTabs();
    } catch (err) {
      placeholder.remove();
      if (err.status !== 401) {
        errorNode.textContent = err.status === 503
          ? "릴레이에 GEMINI_API_KEY가 아직 없어요. Render 환경변수에 키를 넣으면 대화가 됩니다."
          : describeFailure(err);
        show(errorNode);
      }
    } finally {
      state.busy = false;
      el("send").disabled = false;
      input.focus();
    }
  }

  async function requestPublish() {
    const button = el("publish");
    if (!state.room || button.disabled) return;
    if (DEMO) { toast("미리보기 모드입니다. 로그인하면 발행 요청이 전송됩니다."); return; }
    if (!window.confirm("이 방의 대화를 노션 영문·한글 DB에 발행할까요?\n(다음 발행 실행에서 기록되고, 하루 안에 반영됩니다.)")) return;
    button.disabled = true;
    try {
      await api("/api/study/request-publish", {
        method: "POST", body: { week: state.week, room_id: state.roomId },
      });
      toast("발행을 요청했어요. 다음 실행에서 노션에 기록됩니다.");
      await openRoom(state.roomId);
    } catch (err) {
      button.disabled = false;
      if (err.status !== 401) toast(err.message || "발행 요청에 실패했어요.");
    }
  }

  /* ── 🧬 관심 분야 방 ────────────────────────────────── */

  function openFocusSheet() {
    if (DEMO) { toast("미리보기 모드입니다. 로그인하면 붙여넣기 창이 열립니다."); return; }
    el("focus-error").hidden = true;
    show(el("focus-sheet"));
    setTimeout(() => el("focus-text").focus(), 40);
  }

  function closeFocusSheet() {
    hide(el("focus-sheet"));
  }

  function describeFailure(err) {
    const message = err.message || "";
    if (err.status === 503) return "릴레이에 GEMINI_API_KEY가 아직 없어요.";
    if (err.status === 502) {
      if (message.indexOf("429") >= 0) {
        return "지금 제미나이 무료 사용량이 잠깐 찼어요(429). 1분쯤 뒤에 다시 보내 주세요.";
      }
      if (message.indexOf("시간 초과") >= 0) return "제미나이가 제시간에 답하지 못했어요. 잠시 뒤 다시 보내 주세요.";
      return message || "제미나이 응답을 받지 못했어요. 잠시 뒤 다시 시도해 주세요.";
    }
    return message || "요청을 처리하지 못했어요.";
  }

  async function submitFocusResearch() {
    const button = el("focus-add");
    const errorNode = el("focus-error");
    const text = el("focus-text").value.trim().slice(0, 11000);
    if (state.focusBusy) return;
    if (!text) {
      errorNode.textContent = "기사 본문이나 링크를 먼저 붙여넣어 주세요.";
      show(errorNode);
      return;
    }
    if (DEMO) { toast("미리보기 모드입니다."); return; }
    state.focusBusy = true;
    button.disabled = true;
    hide(errorNode);
    const label = button.textContent;
    button.textContent = "PubMed에서 찾는 중…";
    try {
      const data = await api("/api/study/focus/research-add", {
        method: "POST",
        body: {
          week: state.week,
          room_id: state.roomId,
          text,
          max_papers: Number(el("focus-count").value) || 3,
        },
      });
      closeFocusSheet();
      el("focus-text").value = "";
      const added = (data.written || []).length;
      const found = (data.papers || []).length;
      toast(added
        ? `최신 논문 ${found}편을 찾아 노션 DB에 ${added}건 추가했어요.`
        : `최신 논문 ${found}편을 찾았어요. ${(data.warnings || [])[0] || ""}`.trim());
      await openRoom(state.roomId);
    } catch (err) {
      if (err.status !== 401) {
        errorNode.textContent = describeFailure(err);
        show(errorNode);
      }
    } finally {
      state.focusBusy = false;
      button.disabled = false;
      button.textContent = label;
    }
  }

  async function saveFocusSummary() {
    const button = el("focus-save");
    if (!state.room || button.disabled) return;
    if (DEMO) { toast("미리보기 모드입니다. 로그인하면 대화가 요약되어 노션에 저장됩니다."); return; }
    if (!(state.room.messages || []).length) { toast("아직 대화가 없어요."); return; }
    if (!window.confirm("이 방에서 나눈 대화를 요약해 노션 리서치 트래커에 한 행으로 저장할까요?")) return;
    button.disabled = true;
    const label = button.textContent;
    button.textContent = "요약하는 중…";
    try {
      const data = await api("/api/study/focus/save-summary", {
        method: "POST", body: { week: state.week, room_id: state.roomId },
      });
      toast(data.saved
        ? "대화를 요약해 노션에 저장했어요."
        : `요약은 만들었지만 노션에 쓰지는 못했어요. ${(data.warnings || [])[0] || ""}`.trim());
      await openRoom(state.roomId);
    } catch (err) {
      if (err.status !== 401) toast(describeFailure(err));
    } finally {
      button.disabled = false;
      button.textContent = label;
    }
  }

  /* ── 시작 ─────────────────────────────────────────────── */

  function bind() {
    el("logout").addEventListener("click", () => logout(""));
    el("brief-toggle").addEventListener("click", () => setBriefOpen(!state.briefOpen));
    el("focus-close").addEventListener("click", closeFocusSheet);
    el("focus-add").addEventListener("click", submitFocusResearch);
    el("focus-sheet").addEventListener("click", (event) => {
      if (event.target === el("focus-sheet")) closeFocusSheet();
    });
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && !el("focus-sheet").hidden) closeFocusSheet();
    });
    el("chat-form").addEventListener("submit", sendMessage);
    const chatInput = el("chat-input");
    chatInput.addEventListener("keydown", (event) => {
      // 한글·일본어 IME로 조합 중인 엔터는 글자를 확정하는 키다 — 전송하지 않는다.
      if (event.isComposing || event.keyCode === 229 || event.key === "Process") return;
      if (event.key === "Enter" && !event.shiftKey) {
        event.preventDefault();
        el("chat-form").requestSubmit();
      }
    });
    // 조합이 끝난 뒤 남은 글자가 입력창에 다시 붙는 경우를 한 번 더 막는다.
    chatInput.addEventListener("compositionend", () => {
      if (state.busy) return;
      chatInput.style.height = "auto";
      chatInput.style.height = `${Math.min(chatInput.scrollHeight, 140)}px`;
    });
    el("week-select").addEventListener("change", (event) => {
      state.roomId = "";
      loadRooms(event.target.value);
    });
    // 입력한 만큼 입력장 높이를 늘려 준다(최대 140px).
    const input = el("chat-input");
    input.addEventListener("input", () => {
      input.style.height = "auto";
      input.style.height = `${Math.min(input.scrollHeight, 140)}px`;
    });
  }

  /* 미리보기: ?demo=1 이면 릴레이·로그인 없이 이번 주 방 모양을 그대로 보여 줍니다. */
  const DEMO = /(?:^|[?&])demo=1(?:&|$)/.test(location.search);
  const DEMO_ROOMS = [
    { room_id: "ra_case", title: "RA · 허가·보완 사례 연구", week: "2026-W51", message_count: 2, publish_requested: false, published: null,
      brief_md: "## 이번 주 핵심 이슈\n\n- **[EMA CHMP] 12월 회의 신약 10개 승인 권고** (2026-12-11) — CHMP가 10개 신약과 바이오시밀러 1개를 권고하고, 신규 의약품 1건에는 부정적 권고를 냈습니다.\n- **[Health Canada Approval] Ciprofloxacin 라벨 변경** (2026-12-10) — 소아 적응증 관련 라벨 문구가 바뀌었습니다.\n\n## 이번 주에 볼 관점\n\n같은 주에 나온 승인과 부정 권고를 나란히 놓고, 허가 경로 판단이 갈린 지점을 먼저 골라 보세요.",
      opening_question: "이번 주 승인 건에서 허가 경로 판단이 갈린 지점은 어디였나요?",
      issues: [{ title: "[EMA CHMP] 12월 회의 신약 10개 승인 권고", url: "https://www.ema.europa.eu/" }],
      messages: [
        { role: "user", text: "부정 권고 1건은 보완 요구가 아니라 효능 근거 부족으로 보입니다. 제출 전에 어떤 지표를 더 봐야 했을까요?" },
        { role: "gemini", text: "부정 권고의 핵심은 통계적 유의성보다 임상적 유의성입니다. 1차 평가변수가 대리 지표였다면, 사전에 확증적 하위 분석을 설계해 두었는지가 갈림점이 됩니다. 라벨 협상 단계에서 어떤 문구를 확보했는지도 함께 확인해 보세요. 그렇다면 우리가 다음 제출에서 먼저 손봐야 할 것은 통계 계획서일까요, 환자 선정 기준일까요?" },
      ] },
    { room_id: "ra_project", title: "RA · 프로젝트·학습 기록", week: "2026-W51", message_count: 0, publish_requested: false, published: null,
      brief_md: "## 이번 주 핵심 이슈\n\n- **ICH 총회 결과** (2026-12-12) — 작업반 12개가 병행 meeting을 가졌습니다.\n\n## 이번 주에 볼 관점\n\n규제 변화가 진행 중인 프로젝트의 일정표를 어떻게 바꾸는지 정리해 보세요.",
      opening_question: "이번 주 규제 변화가 진행 중인 프로젝트 일정을 바꾸나요?", issues: [], messages: [] },
    { room_id: "focus_research", title: "🧬 관심 분야 · 의학적 동향", week: "2026-W51", message_count: 3, publish_requested: false, published: null,
      brief_md: "## 이 방에서 하는 일\n\n내가 좋아하는 분야의 기사·과학적 사실·논문을 붙여넣으면, 관련 최신 논문과 동향을 찾아\n관심 분야 리서치 트래커에 기록하고, 그 내용을 함께 이야기합니다.\n\n- `🔍 최신 동향 찾아 DB 추가` — 붙여넣은 내용과 같은 주제의 최신 논문을 PubMed에서 찾아 노션에 행으로 넣습니다.\n- `🗒 대화 요약 저장` — 나눈 이야기를 축약해 노션에 한 행으로 남깁니다.\n\n## 내가 따라가는 7개 분야\n\n항암 · 희귀암 · 여성/유방암 · 비만약 · DDS · 쓸개·담도 질환 · 췌장암",
      opening_question: "오늘은 어떤 기사나 논문을 함께 볼까요? 붙여넣어 주시면 최신 동향까지 찾아 드릴게요.",
      issues: [],
      messages: [
        { role: "user", text: "췌장암 3상에서 GLP-1 비슷한 약을 병용했다는 기사를 봤어. 이게 무슨 의미인지 잘 모르겠어." },
        { role: "gemini", text: "GLP-1 수용체 작용제는 원래 혈당과 식욕을 조절하는 약인데, 최근에는 종양 주변의 대사 환경을 바꿔 항암제 반응에 영향을 줄 수 있는지도 연구되고 있어요. 이 기사는 그 가설을 3상에서 확인해 보겠다는 소식으로 보입니다. 아직은 기사 단계이니 논문이 나오면 1차 평가변수가 생존인지 반응률인지부터 보시면 좋겠습니다. 이 결과가 실제 처방으로 이어지려면 어떤 근거가 더 필요하다고 생각하세요?" },
        { role: "db", text: "췌장암 3상 · 항암/Oncology\n1. [췌장암 3상] GLP-1 작용제 병용요법의 무진행생존 분석 (Lancet Oncol 2026 Dec)\n   요약 예시 문장입니다.\n   https://pubmed.ncbi.nlm.nih.gov/00000000/\n노션 리서치 트래커에 1건을 추가했습니다." },
      ] },
  ];

  function boot() {
    restoreBriefOpen();
    bind();
    if (DEMO) {
      state.session = "demo";
      state.email = "미리보기";
      hide(el("login-screen"));
      show(el("app-screen"));
      el("who").textContent = "미리보기 모드 (저장되지 않음)";
      state.weeks = ["2026-W51"];
      state.week = "2026-W51";
      state.rooms = DEMO_ROOMS;
      renderWeeks();
      renderTabs();
      state.room = DEMO_ROOMS[0];
      state.roomId = DEMO_ROOMS[0].room_id;
      show(el("room-panel"));
      renderRoom();
      return;
    }
    state.session = sessionStorage.getItem(KEY.session) || "";
    state.email = sessionStorage.getItem(KEY.email) || "";
    if (!configReady()) { showLogin(""); return; }
    if (state.session) { enterApp(); return; }
    showLogin("");
  }

  boot();
})();
