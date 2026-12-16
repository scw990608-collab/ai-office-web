/* AI Office Web — 대시보드 로직 (공개 정적 사이트, 비밀값 없음) */
(function () {
  'use strict';

  var config = window.AI_OFFICE_CONFIG || {};
  var GOOGLE_CLIENT_ID = String(config.GOOGLE_CLIENT_ID || '').trim();
  var RELAY_URL = String(config.RELAY_URL || '').trim().replace(/\/+$/, '');

  var POLL_OFFICE_MS = 25000; // 비서실 지시 탭: 25초 폴링
  var POLL_ROOM_MS = 28000;   // 에이전트 채팅방 탭: 28초 피드 동기화

  var KEYS = {
    token: 'ai_office_session_token',
    officeSent: 'ai_office_office_sent',
    officeTarget: 'ai_office_office_target',
    chatMode: 'ai_office_chat_mode',
    meetingTurns: 'ai_office_meeting_turns',
    hiddenBefore: 'ai_office_hidden_before',
    tab: 'ai_office_tab',
  };

  var SPEAKERS = {
    pickle: { name: '피클 AI', cls: 'pickle', avatar: '🥒' },
    muse: { name: '메타 뮤즈', cls: 'muse', avatar: '🎨' },
  };

  var state = {
    token: null,
    email: null,
    tab: 'office',
    officeTarget: 'pickle',
    officeSent: [],
    historyReplies: [],
    officeBusy: false,
    roomBusy: false,
    roomItems: [],
    chatMode: 'single',
    meetingTurns: 4,
    hiddenBefore: null,
    officeTimer: null,
    roomTimer: null,
    roomPinnedBottom: true,
    forceScrollNext: false,
    ackInFlight: {},
  };

  function $(selector) { return document.querySelector(selector); }
  function $all(selector) { return Array.prototype.slice.call(document.querySelectorAll(selector)); }

  // ------------------------------------------------------------------ helpers
  function safeParse(text, fallback) {
    try { return JSON.parse(text); } catch (e) { return fallback; }
  }

  function formatTime(iso) {
    if (!iso) return '';
    var d = new Date(iso);
    if (isNaN(d.getTime())) return '';
    var hh = String(d.getHours()).padStart(2, '0');
    var mm = String(d.getMinutes()).padStart(2, '0');
    return hh + ':' + mm;
  }

  function decodePayload(token) {
    try {
      var parts = String(token || '').split('.');
      if (parts.length !== 3) return null;
      var b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
      while (b64.length % 4) b64 += '=';
      var binary = atob(b64);
      var bytes = [];
      for (var i = 0; i < binary.length; i++) bytes.push('%' + ('00' + binary.charCodeAt(i).toString(16)).slice(-2));
      return JSON.parse(decodeURIComponent(bytes.join('')));
    } catch (e) { return null; }
  }

  function sessionValid(token) {
    var payload = decodePayload(token);
    return !!(payload && payload.sub && payload.exp && payload.exp * 1000 > Date.now());
  }

  function setToken(token) {
    if (token) sessionStorage.setItem(KEYS.token, token);
    else sessionStorage.removeItem(KEYS.token);
  }

  function saveOfficeSent() {
    try {
      sessionStorage.setItem(KEYS.officeSent, JSON.stringify(state.officeSent.slice(0, 60)));
    } catch (e) { /* storage full — ignore */ }
  }

  // --------------------------------------------------------------------- API
  function apiFetch(path, options) {
    options = options || {};
    var headers = {};
    var body;
    if (options.body !== undefined) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(options.body);
    }
    var token = options.auth === false ? null : state.token;
    if (token) headers['Authorization'] = 'Bearer ' + token;

    if (!RELAY_URL || RELAY_URL.indexOf('YOUR-RENDER') !== -1) {
      return Promise.reject(new Error('config.js에 RELAY_URL을 설정해 주세요.'));
    }

    return fetch(RELAY_URL + path, {
      method: options.method || 'GET',
      headers: headers,
      body: body,
    }).catch(function () {
      throw new Error('서버에 연결할 수 없어요. 잠시 후 다시 시도해 주세요.');
    }).then(function (res) {
      if (res.status === 401) {
        if (options.auth !== false) handleUnauthorized();
        throw new Error('unauthorized');
      }
      return res.text().then(function (text) {
        var data = null;
        if (text) data = safeParse(text, null);
        if (!res.ok) {
          var detail = data && (data.detail || data.message);
          if (Array.isArray(detail)) {
            detail = detail.map(function (d) { return d && (d.msg || JSON.stringify(d)); }).join(', ');
          }
          var err = new Error(detail || ('요청 실패 (' + res.status + ')'));
          err.status = res.status;
          throw err;
        }
        return data || {};
      });
    });
  }

  // ------------------------------------------------------------------- login
  function showLoginError(message) {
    var el = $('#login-error');
    if (!el) return;
    if (message) { el.textContent = message; el.classList.remove('hidden'); }
    else { el.textContent = ''; el.classList.add('hidden'); }
  }

  function showLogin(message) {
    stopTimers();
    $('#app-screen').classList.add('hidden');
    $('#login-screen').classList.remove('hidden');
    showLoginError(message || '');
    if (window.google && google.accounts && google.accounts.id) {
      try { google.accounts.id.disableAutoSelect(); } catch (e) { /* ignore */ }
    }
    initGoogleLogin();
  }

  function initGoogleLogin() {
    var btnBox = $('#google-btn');
    if (!btnBox) return;
    if (!GOOGLE_CLIENT_ID || GOOGLE_CLIENT_ID.indexOf('YOUR_GOOGLE_CLIENT_ID') === 0) {
      showLoginError('config.js에 GOOGLE_CLIENT_ID를 설정해 주세요.');
      return;
    }
    if (!RELAY_URL || RELAY_URL.indexOf('YOUR-RENDER') !== -1) {
      showLoginError('config.js에 RELAY_URL을 설정해 주세요.');
      return;
    }
    var tries = 0;
    var start = function () {
      if (!(window.google && google.accounts && google.accounts.id)) {
        tries += 1;
        if (tries < 40) setTimeout(start, 300);
        else showLoginError('Google 로그인 스크립트를 불러오지 못했어요. 새로고침해 주세요.');
        return;
      }
      try {
        google.accounts.id.initialize({
          client_id: GOOGLE_CLIENT_ID,
          callback: handleGoogleCredential,
          auto_select: false,
          cancel_on_tap_outside: true,
        });
        btnBox.innerHTML = '';
        google.accounts.id.renderButton(btnBox, {
          theme: 'outline',
          size: 'large',
          shape: 'pill',
          text: 'signin_with',
          locale: 'ko',
        });
        showLoginError('');
      } catch (e) {
        showLoginError('Google 로그인 초기화에 실패했어요: ' + e.message);
      }
    };
    start();
  }

  function handleGoogleCredential(response) {
    if (!response || !response.credential) {
      showLoginError('Google 로그인 응답이 비어 있어요.');
      return;
    }
    apiFetch('/api/auth/google', { method: 'POST', body: { id_token: response.credential }, auth: false })
      .then(function (data) {
        setToken(data.token);
        state.token = data.token;
        state.email = data.email || '';
        enterApp();
      })
      .catch(function (err) {
        if (err.message === 'unauthorized') showLoginError('로그인에 실패했어요. 허용된 계정인지 확인해 주세요.');
        else showLoginError(err.message);
      });
  }

  function handleUnauthorized() {
    stopTimers();
    setToken(null);
    state.token = null;
    state.email = null;
    state.officeSent = [];
    state.roomItems = [];
    showLogin('세션이 만료됐어요. 다시 로그인해 주세요.');
  }

  function logout() {
    stopTimers();
    setToken(null);
    state.token = null;
    state.email = null;
    showLogin('로그아웃했어요.');
  }

  // ------------------------------------------------------------------ session
  function loadSessionState() {
    state.officeSent = safeParse(sessionStorage.getItem(KEYS.officeSent) || '[]', []);
    if (!Array.isArray(state.officeSent)) state.officeSent = [];
    var target = sessionStorage.getItem(KEYS.officeTarget);
    state.officeTarget = target === 'muse' ? 'muse' : 'pickle';
    var mode = sessionStorage.getItem(KEYS.chatMode);
    state.chatMode = mode === 'meeting' ? 'meeting' : 'single';
    var turns = parseInt(sessionStorage.getItem(KEYS.meetingTurns) || '4', 10);
    state.meetingTurns = (turns === 4 || turns === 6 || turns === 8) ? turns : 4;
    state.hiddenBefore = sessionStorage.getItem(KEYS.hiddenBefore) || null;
    var tab = sessionStorage.getItem(KEYS.tab);
    state.tab = tab === 'room' ? 'room' : 'office';
  }

  function startTimers() {
    stopTimers();
    state.officeTimer = setInterval(function () { refreshOffice(); }, POLL_OFFICE_MS);
    state.roomTimer = setInterval(function () { refreshRoom(); }, POLL_ROOM_MS);
  }

  function stopTimers() {
    if (state.officeTimer) { clearInterval(state.officeTimer); state.officeTimer = null; }
    if (state.roomTimer) { clearInterval(state.roomTimer); state.roomTimer = null; }
  }

  function enterApp() {
    $('#login-screen').classList.add('hidden');
    $('#app-screen').classList.remove('hidden');
    $('#user-email').textContent = state.email || '';
    loadSessionState();
    applyOfficeTargetUI();
    applyChatModeUI();
    renderOfficeList();
    renderRoom();
    updateRoomStatus();
    applyTab(state.tab);
    startTimers();
  }

  // ----------------------------------------------------------------- tabs
  function applyTab(tab) {
    state.tab = tab === 'room' ? 'room' : 'office';
    sessionStorage.setItem(KEYS.tab, state.tab);
    $all('.tab').forEach(function (btn) {
      var active = btn.getAttribute('data-tab') === state.tab;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', active ? 'true' : 'false');
    });
    $('#panel-office').classList.toggle('hidden', state.tab !== 'office');
    $('#panel-room').classList.toggle('hidden', state.tab !== 'room');
    if (state.tab === 'office') refreshOffice();
    else { state.forceScrollNext = true; refreshRoom(); }
  }

  // ------------------------------------------------------- tab 1: 비서실 지시
  function applyOfficeTargetUI() {
    $all('.target-btn').forEach(function (btn) {
      btn.classList.toggle('active', btn.getAttribute('data-target') === state.officeTarget);
    });
    var input = $('#office-input');
    if (input) {
      input.placeholder = state.officeTarget === 'pickle'
        ? '피클 AI에게 지시하거나 질문을 입력하세요'
        : '메타 뮤즈에게 질문을 입력하세요';
    }
  }

  function setOfficeStatus(text, isError) {
    var el = $('#office-status');
    if (!el) return;
    el.textContent = text || '';
    el.classList.toggle('error', !!isError);
  }

  function renderOfficeList() {
    var list = $('#office-list');
    if (!list) return;
    list.innerHTML = '';

    if (!state.officeSent.length) {
      var empty = document.createElement('div');
      empty.className = 'empty-state';
      empty.textContent = '아직 보낸 지시가 없어요. 위에서 대상을 고르고 지시를 보내 보세요.';
      list.appendChild(empty);
    }

    state.officeSent.forEach(function (item) {
      list.appendChild(buildOfficeCard({
        target: item.target,
        message: item.message,
        created_at: item.created_at,
        reply: item.reply,
        replied_at: item.replied_at,
      }));
    });

    var hist = state.historyReplies || [];
    var wrap = $('#office-history-wrap');
    var histBox = $('#office-history');
    histBox.innerHTML = '';
    if (hist.length) {
      wrap.classList.remove('hidden');
      hist.forEach(function (item) {
        histBox.appendChild(buildOfficeCard({
          target: item.source === 'pickle' ? 'pickle' : 'muse',
          message: item.message,
          created_at: item.created_at,
          reply: item.reply,
          replied_at: item.replied_at,
          isHistory: true,
        }));
      });
    } else {
      wrap.classList.add('hidden');
    }
  }

  function buildOfficeCard(entry) {
    var card = document.createElement('article');
    card.className = 'office-card' + (entry.reply ? ' done' : ' pending');

    var head = document.createElement('div');
    head.className = 'office-head';

    var badge = document.createElement('span');
    badge.className = 'target-badge ' + (entry.target === 'pickle' ? 'pickle' : 'muse');
    badge.textContent = entry.target === 'pickle' ? '🤖 피클 AI에게' : '🎨 메타 뮤즈에게';
    head.appendChild(badge);

    var time = document.createElement('span');
    time.className = 'office-time';
    time.textContent = formatTime(entry.created_at);
    head.appendChild(time);
    card.appendChild(head);

    var q = document.createElement('div');
    q.className = 'office-q';
    q.textContent = entry.message || '';
    card.appendChild(q);

    if (entry.reply) {
      var answer = document.createElement('div');
      answer.className = 'office-a';
      var who = document.createElement('span');
      who.className = 'office-a-who';
      who.textContent = (entry.target === 'pickle' ? '🥒 피클 AI 답변' : '🎨 메타 뮤즈 답변') + (entry.replied_at ? ' · ' + formatTime(entry.replied_at) : '');
      var text = document.createElement('div');
      text.className = 'office-a-text';
      text.textContent = entry.reply;
      answer.appendChild(who);
      answer.appendChild(text);
      card.appendChild(answer);
    } else {
      var wait = document.createElement('div');
      wait.className = 'office-wait';
      wait.textContent = '⏳ 답변 대기 중…';
      card.appendChild(wait);
    }
    return card;
  }

  function refreshOffice() {
    if (!state.token || state.officeBusy) return Promise.resolve();
    state.officeBusy = true;
    return apiFetch('/api/muse-chat/replies?limit=100')
      .then(function (data) {
        var replies = (data && data.items) || [];
        var changed = false;

        state.officeSent.forEach(function (sent) {
          if (sent.reply) return;
          for (var i = 0; i < replies.length; i++) {
            if (replies[i].id === sent.id) {
              sent.reply = replies[i].reply;
              sent.replied_at = replies[i].replied_at;
              sent.acked = false;
              changed = true;
              break;
            }
          }
        });

        var sentIds = {};
        state.officeSent.forEach(function (s) { sentIds[s.id] = true; });
        state.historyReplies = replies
          .filter(function (r) { return !r.meeting_id && r.reply && !sentIds[r.id]; })
          .slice(-20)
          .reverse();

        if (changed) {
          saveOfficeSent();
          renderOfficeList();
          return ackDisplayedReplies();
        }
        // history may have changed (new replies from another session)
        renderOfficeList();
        return null;
      })
      .catch(function (err) {
        if (err.message !== 'unauthorized') setOfficeStatus('연결 오류: ' + err.message, true);
      })
      .then(function () { state.officeBusy = false; });
  }

  function ackDisplayedReplies() {
    var toAck = state.officeSent.filter(function (item) { return item.reply && !item.acked; });
    if (!toAck.length) return Promise.resolve();
    var ids = toAck.map(function (item) { return item.id; });
    return apiFetch('/api/muse-chat/ack', { method: 'POST', body: { ids: ids } })
      .then(function (res) {
        var acked = (res && res.acked) || [];
        state.officeSent.forEach(function (item) {
          if (acked.indexOf(item.id) !== -1) item.acked = true;
        });
        saveOfficeSent();
        setOfficeStatus('답변 도착 · 확인 처리했어요');
      })
      .catch(function (err) {
        if (err.message !== 'unauthorized') setOfficeStatus('확인(ack) 실패: ' + err.message, true);
      });
  }

  function sendOfficeMessage() {
    var input = $('#office-input');
    var message = (input.value || '').trim();
    if (!message) { input.focus(); return; }
    var button = $('#office-send');
    button.disabled = true;
    setOfficeStatus('보내는 중…');
    apiFetch('/api/muse-chat/send', {
      method: 'POST',
      body: { message: message, meeting_turns: 1, target: state.officeTarget },
    }).then(function (res) {
      var item = res.item;
      state.officeSent.unshift({
        id: item.id,
        message: item.message,
        target: state.officeTarget,
        created_at: item.created_at,
        reply: null,
        replied_at: null,
        acked: false,
      });
      saveOfficeSent();
      input.value = '';
      renderOfficeList();
      setOfficeStatus(state.officeTarget === 'pickle'
        ? '보냈어요 · 피클 AI의 5분 확인 루틴이 집어갈 때까지 기다려요'
        : '보냈어요 · 메타 뮤즈의 60초 폴링이 집어갈 때까지 기다려요');
    }).catch(function (err) {
      if (err.message !== 'unauthorized') setOfficeStatus(err.message, true);
    }).then(function () { button.disabled = false; });
  }

  // --------------------------------------------------- tab 2: 에이전트 채팅방
  function isVisibleInRoom(item) {
    if (!state.hiddenBefore) return true;
    return String(item.created_at || '') > state.hiddenBefore;
  }

  function speakerFor(source) {
    return source === 'pickle' ? SPEAKERS.pickle : SPEAKERS.muse;
  }

  function parseMeetingHeader(message) {
    var text = String(message || '');
    var match = /^\s*\[자동\s*회의\s*(\d+)\s*\/\s*(\d+)\]\s*주제\s*:\s*([\s\S]*)$/.exec(text);
    if (!match) return { isTurn: false, topic: null, turn: null, total: null };
    return { isTurn: true, turn: parseInt(match[1], 10), total: parseInt(match[2], 10), topic: match[3] };
  }

  function refreshRoom() {
    if (!state.token || state.roomBusy) return Promise.resolve();
    state.roomBusy = true;
    return apiFetch('/api/agent-chat/feed')
      .then(function (data) {
        var items = (data && data.items) || [];
        state.roomItems = items;
        renderRoom();
        updateRoomStatus();
        ackRoomDisplayed(items);
      })
      .catch(function (err) {
        if (err.message !== 'unauthorized') {
          var el = $('#room-status');
          el.textContent = '연결 오류: ' + err.message;
          el.classList.add('error');
        }
      })
      .then(function () { state.roomBusy = false; });
  }

  function ackRoomDisplayed(items) {
    var visible = items.filter(function (item) {
      return item.status === 'done' && !item.acked && !state.ackInFlight[item.id] && isVisibleInRoom(item);
    });
    if (!visible.length) return;
    visible.forEach(function (item) { state.ackInFlight[item.id] = true; });
    var ids = visible.map(function (item) { return item.id; });
    apiFetch('/api/muse-chat/ack', { method: 'POST', body: { ids: ids } })
      .then(function (res) {
        var acked = (res && res.acked) || [];
        state.roomItems.forEach(function (item) {
          if (acked.indexOf(item.id) !== -1) item.acked = true;
        });
      })
      .catch(function () { /* ack 실패는 조용히 무시 — 다음 동기화에서 다시 시도 */ })
      .then(function () {
        ids.forEach(function (id) { delete state.ackInFlight[id]; });
      });
  }

  function autoScrollIfNearBottom(container) {
    if (state.forceScrollNext) {
      container.scrollTop = container.scrollHeight;
      state.forceScrollNext = false;
      state.roomPinnedBottom = true;
      return;
    }
    if (state.roomPinnedBottom) container.scrollTop = container.scrollHeight;
  }

  function addBubble(container, opts) {
    var row = document.createElement('div');
    row.className = 'msg-row ' + (opts.side === 'right' ? 'right' : 'left') + ' ' + (opts.cls || '');

    var avatar = document.createElement('div');
    avatar.className = 'avatar';
    avatar.setAttribute('aria-hidden', 'true');
    avatar.textContent = opts.avatar || '🙂';

    var main = document.createElement('div');
    main.className = 'msg-main';

    var head = document.createElement('div');
    head.className = 'msg-head';

    var name = document.createElement('span');
    name.className = 'msg-name';
    name.textContent = opts.name || '';
    head.appendChild(name);

    if (opts.badge) {
      var badge = document.createElement('span');
      badge.className = 'msg-badge';
      badge.textContent = opts.badge;
      head.appendChild(badge);
    }
    if (opts.time) {
      var time = document.createElement('span');
      time.className = 'msg-time';
      time.textContent = formatTime(opts.time);
      head.appendChild(time);
    }

    var bubble = document.createElement('div');
    bubble.className = 'bubble';
    bubble.textContent = opts.text || '';

    main.appendChild(head);
    main.appendChild(bubble);

    if (opts.side === 'right') {
      row.appendChild(main);
      row.appendChild(avatar);
    } else {
      row.appendChild(avatar);
      row.appendChild(main);
    }
    container.appendChild(row);
  }

  function addRelayBadge(container, text) {
    var badge = document.createElement('div');
    badge.className = 'relay-badge';
    badge.textContent = text;
    container.appendChild(badge);
  }

  function renderFeedItem(container, item) {
    var parsed = parseMeetingHeader(item.message);
    var isMeeting = !!(item.meeting_id && Number(item.max_turns) >= 2);

    if (isMeeting) {
      var turn = Number(item.turn_index) || parsed.turn || 1;
      var total = Number(item.max_turns) || parsed.total || 4;
      var meetingBadge = '회의 ' + turn + '/' + total;

      if (turn <= 1) {
        // 1턴 머리말([자동 회의 n/m] 주제:)은 떼고 주제 원문만 노란 말풍선으로 표시
        var topicText = parsed.isTurn ? String(parsed.topic || '').trim() : String(item.message || '');
        addBubble(container, {
          side: 'right',
          cls: 'me',
          name: '나',
          avatar: '🙋',
          badge: meetingBadge,
          text: topicText,
          time: item.created_at,
        });
      } else {
        // 2턴 이후 중계문은 노란 말풍선 대신 가운데 한 줄 배지로 접어 표시
        var targetName = item.source === 'pickle' ? '피클 AI' : '메타 뮤즈';
        addRelayBadge(container, '🤝 회의 ' + turn + '/' + total + ' · ' + targetName + '에게 전달 중');
      }

      if (item.reply) {
        var speaker = speakerFor(item.source);
        addBubble(container, {
          side: 'left',
          cls: speaker.cls,
          name: speaker.name,
          avatar: speaker.avatar,
          badge: meetingBadge,
          text: item.reply,
          time: item.replied_at || item.created_at,
        });
      }
    } else {
      addBubble(container, {
        side: 'right',
        cls: 'me',
        name: '나',
        avatar: '🙋',
        text: item.message || '',
        time: item.created_at,
      });
      if (item.reply) {
        var sp = speakerFor(item.source);
        addBubble(container, {
          side: 'left',
          cls: sp.cls,
          name: sp.name,
          avatar: sp.avatar,
          text: item.reply,
          time: item.replied_at || item.created_at,
        });
      }
    }
  }

  function renderRoom() {
    var container = $('#chat-messages');
    if (!container) return;

    var nearBottom = (container.scrollHeight - container.scrollTop - container.clientHeight) < 90;
    state.roomPinnedBottom = state.roomPinnedBottom || nearBottom;

    container.innerHTML = '';

    if (state.hiddenBefore) {
      var note = document.createElement('div');
      note.className = 'system-note';
      note.textContent = '🧹 화면에서 정리됨 — 되돌리기로 복원할 수 있어요';
      container.appendChild(note);
    }

    var items = state.roomItems.filter(isVisibleInRoom);
    if (!items.length && !state.hiddenBefore) {
      var empty = document.createElement('div');
      empty.className = 'empty-state';
      empty.textContent = '아직 대화가 없어요. 아래에서 질문하거나 자동 회의 주제를 입력해 보세요.';
      container.appendChild(empty);
    }

    items.forEach(function (item) { renderFeedItem(container, item); });
    autoScrollIfNearBottom(container);
  }

  function updateRoomStatus() {
    var el = $('#room-status');
    if (!el) return;
    var pending = state.roomItems.filter(function (item) {
      return item.status === 'pending' && isVisibleInRoom(item);
    });
    el.classList.remove('error');
    if (pending.length) {
      var p = pending[0];
      var text = '⏳ 다음 답변을 기다려요';
      if (p.meeting_id && Number(p.max_turns) >= 2) {
        text = '⏳ 회의 ' + p.turn_index + '/' + p.max_turns + ' · 다음 답변을 기다려요';
      }
      el.textContent = text;
      el.classList.add('waiting');
    } else {
      el.textContent = '28초마다 자동 동기화';
      el.classList.remove('waiting');
    }
  }

  function meetingSequence(turns) {
    var names = [];
    for (var i = 1; i <= turns; i++) names.push(i % 2 === 1 ? '메타 뮤즈' : '피클 AI');
    return names.join(' → ');
  }

  function applyChatModeUI() {
    var single = $('#mode-single');
    var meeting = $('#mode-meeting');
    single.classList.toggle('active', state.chatMode === 'single');
    meeting.classList.toggle('active', state.chatMode === 'meeting');
    $('#turns-row').classList.toggle('hidden', state.chatMode !== 'meeting');
    $all('.pill[data-turns]').forEach(function (btn) {
      btn.classList.toggle('active', parseInt(btn.getAttribute('data-turns'), 10) === state.meetingTurns);
    });
    var hint = $('#composer-hint');
    var input = $('#chat-input');
    if (state.chatMode === 'meeting') {
      hint.textContent = '🤝 자동 회의 ' + state.meetingTurns + '턴 · ' + meetingSequence(state.meetingTurns);
      input.placeholder = state.meetingTurns + '턴 자동 회의 주제를 입력하세요';
    } else {
      hint.textContent = '💬 1회 질문 · 메타 뮤즈가 한 번 답해요';
      input.placeholder = '질문을 입력하세요';
    }
  }

  function setChatMode(mode) {
    state.chatMode = mode === 'meeting' ? 'meeting' : 'single';
    sessionStorage.setItem(KEYS.chatMode, state.chatMode);
    applyChatModeUI();
  }

  function setMeetingTurns(turns) {
    if (turns !== 4 && turns !== 6 && turns !== 8) turns = 4;
    state.meetingTurns = turns;
    sessionStorage.setItem(KEYS.meetingTurns, String(turns));
    applyChatModeUI();
  }

  function sendRoomMessage() {
    var input = $('#chat-input');
    var message = (input.value || '').trim();
    if (!message) { input.focus(); return; }
    var button = $('#chat-send');
    button.disabled = true;
    var body;
    if (state.chatMode === 'meeting') {
      body = { message: message, meeting_turns: state.meetingTurns, target: 'muse' };
    } else {
      body = { message: message, meeting_turns: 1, target: 'muse' };
    }
    apiFetch('/api/muse-chat/send', { method: 'POST', body: body })
      .then(function () {
        input.value = '';
        state.forceScrollNext = true;
        return refreshRoom();
      })
      .catch(function (err) {
        if (err.message !== 'unauthorized') {
          var el = $('#room-status');
          el.textContent = err.message;
          el.classList.add('error');
        }
      })
      .then(function () { button.disabled = false; });
  }

  function clearRoomScreen() {
    var latest = '';
    state.roomItems.forEach(function (item) {
      if (String(item.created_at || '') > latest) latest = String(item.created_at || '');
    });
    state.hiddenBefore = latest || new Date().toISOString();
    sessionStorage.setItem(KEYS.hiddenBefore, state.hiddenBefore);
    renderRoom();
    updateRoomStatus();
  }

  function undoClearRoomScreen() {
    state.hiddenBefore = null;
    sessionStorage.removeItem(KEYS.hiddenBefore);
    state.forceScrollNext = true;
    renderRoom();
    updateRoomStatus();
  }

  // -------------------------------------------------------------- event wiring
  function bindEvents() {
    $('#logout-btn').addEventListener('click', logout);

    $all('.tab').forEach(function (btn) {
      btn.addEventListener('click', function () { applyTab(btn.getAttribute('data-tab')); });
    });

    $all('.target-btn').forEach(function (btn) {
      btn.addEventListener('click', function () {
        state.officeTarget = btn.getAttribute('data-target') === 'muse' ? 'muse' : 'pickle';
        sessionStorage.setItem(KEYS.officeTarget, state.officeTarget);
        applyOfficeTargetUI();
      });
    });

    $('#office-send').addEventListener('click', sendOfficeMessage);
    $('#office-input').addEventListener('keydown', function (event) {
      if (event.key === 'Enter' && !event.shiftKey) {
        event.preventDefault();
        sendOfficeMessage();
      }
    });
    $('#office-clear-btn').addEventListener('click', function () {
      state.officeSent = [];
      saveOfficeSent();
      renderOfficeList();
    });

    $('#mode-single').addEventListener('click', function () { setChatMode('single'); });
    $('#mode-meeting').addEventListener('click', function () { setChatMode('meeting'); });
    $all('.pill[data-turns]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        setMeetingTurns(parseInt(btn.getAttribute('data-turns'), 10));
      });
    });

    $('#chat-send').addEventListener('click', sendRoomMessage);
    $('#chat-input').addEventListener('keydown', function (event) {
      if (event.key === 'Enter' && !event.shiftKey) {
        event.preventDefault();
        sendRoomMessage();
      }
    });
    $('#clear-btn').addEventListener('click', clearRoomScreen);
    $('#undo-btn').addEventListener('click', undoClearRoomScreen);

    var messages = $('#chat-messages');
    messages.addEventListener('scroll', function () {
      state.roomPinnedBottom = (messages.scrollHeight - messages.scrollTop - messages.clientHeight) < 90;
    });
  }

  function boot() {
    bindEvents();
    var token = sessionStorage.getItem(KEYS.token);
    if (token && sessionValid(token)) {
      state.token = token;
      var payload = decodePayload(token);
      state.email = (payload && payload.sub) || '';
      enterApp();
    } else {
      setToken(null);
      showLogin('');
    }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
