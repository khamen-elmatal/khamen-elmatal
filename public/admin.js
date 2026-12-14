/* لوحة الأدمن — كل التحقق على السيرفر، والواجهة بتعرض وتبعت بس */
(function () {
  'use strict';

  var $ = function (id) { return document.getElementById(id); };
  var REFRESH_MS = 5000;
  var timer = null;
  var loggedIn = false;
  var lastReports = null;

  // ---------- أدوات ----------
  function escapeHtml(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function fmtTime(iso) {
    if (!iso) return '—';
    var d = new Date(iso);
    if (isNaN(d.getTime())) return '—';
    try {
      return d.toLocaleString('ar-EG', {
        day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false
      });
    } catch (e) {
      return d.toISOString();
    }
  }

  function toast(msg, ms) {
    var box = $('toast');
    box.textContent = msg || '';
    box.classList.add('show');
    clearTimeout(toast._t);
    toast._t = setTimeout(function () { box.classList.remove('show'); }, ms || 3200);
  }

  function api(path, options) {
    var opts = options || {};
    return fetch(path, {
      method: opts.method || 'GET',
      credentials: 'same-origin',
      headers: opts.body ? { 'Content-Type': 'application/json' } : undefined,
      body: opts.body ? JSON.stringify(opts.body) : undefined,
      cache: 'no-store'
    }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) {
        if (!res.ok || data.ok === false) {
          var err = new Error((data && data.error) || 'حصلت مشكلة (' + res.status + ')');
          err.status = res.status;
          err.data = data;
          throw err;
        }
        return data;
      });
    });
  }

  // ---------- الدخول ----------
  function showLogin(message) {
    loggedIn = false;
    stopTimer();
    $('dash-view').hidden = true;
    $('login-view').hidden = false;
    $('logout-btn').hidden = true;
    $('who').textContent = '';
    if (message) {
      $('login-error').textContent = message;
    }
  }

  function showDash(user, expiresAt) {
    loggedIn = true;
    $('login-view').hidden = true;
    $('dash-view').hidden = false;
    $('logout-btn').hidden = false;
    $('who').textContent = user + ' · الجلسة لحد ' + fmtTime(expiresAt);
    $('login-error').textContent = '';
    $('admin-pass').value = '';
    startTimer();
    refresh();
  }

  function startTimer() {
    stopTimer();
    timer = setInterval(function () {
      if (document.visibilityState === 'hidden') return;
      refresh();
    }, REFRESH_MS);
  }

  function stopTimer() {
    if (timer) clearInterval(timer);
    timer = null;
  }

  $('login-form').addEventListener('submit', function (e) {
    e.preventDefault();
    var btn = $('login-btn');
    var error = $('login-error');
    error.textContent = '';
    btn.disabled = true;
    btn.textContent = 'بيدخل…';

    api('/admin/api/login', {
      method: 'POST',
      body: { username: $('admin-user').value.trim(), password: $('admin-pass').value }
    }).then(function (res) {
      showDash(res.user, res.expiresAt);
      toast('أهلاً ' + res.user);
    }).catch(function (err) {
      error.textContent = err.message;
    }).then(function () {
      btn.disabled = false;
      btn.textContent = 'دخول';
    });
  });

  $('logout-btn').addEventListener('click', function () {
    api('/admin/api/logout', { method: 'POST' })
      .catch(function () { /* حتى لو فشل، بنقفل الواجهة */ })
      .then(function () { showLogin('خرجت من اللوحة.'); });
  });

  // ---------- التحديث ----------
  function refresh() {
    if (!loggedIn) return;
    return Promise.all([
      api('/admin/api/overview'),
      api('/admin/api/reports?limit=100')
    ]).then(function (out) {
      renderReports(out[1]);
      renderOverview(out[0]);
    }).catch(function (err) {
      if (err.status === 401) {
        showLogin('الجلسة خلصت — سجّل دخول تاني.');
      } else {
        toast(err.message);
      }
    });
  }

  var PHASE = {
    lobby: 'انتظار لاعبين',
    playing: 'شغالة',
    roundEnd: 'بين الجولات',
    finished: 'خلصت'
  };

  var KILL = {
    off: { label: 'شغال عادي', hint: 'الدخول مفتوح واللعب شغال.', cls: '' },
    entry: { label: 'الدخول مقفول', hint: 'لاعبين جدد مش بيدخلوا، والأوض الشغالة بتكمل.', cls: 'entry' },
    full: { label: 'اللعب واقف', hint: 'الدخول مقفول وكل الأوض متوقفة — الجولات بترجع تكمل أول ما تشغّلها.', cls: 'full' }
  };

  function renderOverview(data) {
    var kill = KILL[data.killSwitch] || KILL.off;
    var state = $('kill-state');
    state.textContent = kill.label;
    state.className = 'state ' + kill.cls;
    $('kill-hint').textContent = kill.hint;

    var rooms = data.rooms || [];
    var stats = [
      { n: rooms.length, label: 'أوض شغالة' },
      { n: data.totals ? data.totals.players : 0, label: 'لاعبين دلوقتي' },
      { n: (lastReports && lastReports.total) || 0, label: 'بلاغات متسجلة' }
    ];
    $('stats').innerHTML = stats.map(function (s) {
      return '<div class="stat"><b>' + escapeHtml(s.n) + '</b><span>' + escapeHtml(s.label) + '</span></div>';
    }).join('');

    $('rooms-stamp').textContent = 'آخر تحديث ' + fmtTime(data.now);

    var box = $('rooms');
    box.innerHTML = '';
    $('rooms-empty').hidden = rooms.length > 0;

    rooms.forEach(function (room) {
      var card = document.createElement('div');
      card.className = 'room' + (room.paused ? ' paused' : '');

      var badges = '<span class="badge ' + escapeHtml(room.phase) + '">' + escapeHtml(PHASE[room.phase] || room.phase) + '</span>';
      if (room.paused) badges += '<span class="badge paused">متوقفة</span>';

      var head = document.createElement('div');
      head.className = 'room-head';
      head.innerHTML =
        '<span class="room-label">أوضة</span><span class="room-code" dir="ltr">' + escapeHtml(room.code) + '</span>' +
        badges +
        '<span class="room-meta">جولة ' + escapeHtml(room.roundIndex) + '/' + escapeHtml(room.roundTotal) +
        ' · ' + escapeHtml(room.playerCount) + '/' + escapeHtml(room.maxPlayers) + ' لاعبين' +
        ' · آخر حركة ' + escapeHtml(fmtTime(new Date(room.lastActivity).toISOString())) + '</span>';
      card.appendChild(head);

      var players = document.createElement('div');
      players.className = 'players';
      if (!room.players.length) {
        players.innerHTML = '<span class="hint">مفيش لاعبين</span>';
      }
      room.players.forEach(function (p) {
        var chip = document.createElement('span');
        chip.className = 'player';
        chip.innerHTML =
          '<span>' + escapeHtml(p.name) + '</span>' +
          '<span class="score">' + escapeHtml(p.score) + ' نقطة</span>';
        var kick = document.createElement('button');
        kick.type = 'button';
        kick.className = 'kick';
        kick.title = 'اطرد ' + p.name;
        kick.setAttribute('aria-label', 'اطرد ' + p.name);
        kick.textContent = '×';
        kick.addEventListener('click', function () { kickPlayer(room.code, p); });
        chip.appendChild(kick);
        players.appendChild(chip);
      });
      card.appendChild(players);

      var msgs = document.createElement('details');
      msgs.className = 'msgs';
      msgs.open = true;
      var summary = document.createElement('summary');
      summary.textContent = 'الشات (' + room.messages.length + ' رسالة) — اضغط على «احذف» عشان تشيل أي رسالة';
      msgs.appendChild(summary);

      var list = document.createElement('div');
      list.className = 'msg-list';
      if (!room.messages.length) {
        list.innerHTML = '<p class="hint">الشات فاضي.</p>';
      }
      room.messages.slice().reverse().forEach(function (m) {
        var row = document.createElement('div');
        row.className = 'msg-row' + (m.kind === 'system' ? ' system' : '');
        var who = m.kind === 'system' ? 'النظام' : (m.name || '؟');
        row.innerHTML =
          '<span class="who-name">' + escapeHtml(who) + ':</span>' +
          '<span class="body">' + escapeHtml(m.text) + '</span>';
        var del = document.createElement('button');
        del.type = 'button';
        del.className = 'del';
        del.textContent = 'احذف';
        del.addEventListener('click', function () { deleteMessage(room.code, m); });
        row.appendChild(del);
        list.appendChild(row);
      });
      msgs.appendChild(list);
      card.appendChild(msgs);

      box.appendChild(card);
    });
  }

  function renderReports(data) {
    lastReports = data;
    var body = $('reports-body');
    var reports = data.reports || [];
    body.innerHTML = '';
    reports.forEach(function (r) {
      var tr = document.createElement('tr');
      tr.innerHTML =
        '<td class="time">' + escapeHtml(fmtTime(r.at)) + '</td>' +
        '<td>' + escapeHtml(r.room || '—') + '</td>' +
        '<td>' + escapeHtml(r.reporter || '—') + '</td>' +
        '<td>' + escapeHtml(r.target || '—') + '</td>' +
        '<td class="text">' + escapeHtml(r.text || '') + '</td>';
      body.appendChild(tr);
    });
    $('reports-empty').hidden = reports.length > 0;
    $('reports-stamp').textContent = reports.length + ' بلاغ (من ' + (data.total || 0) + ')';
    if (data.file) {
      $('reports-file').innerHTML = 'ملف البلاغات: <span class="path">' + escapeHtml(data.file) + '</span>';
    } else {
      $('reports-file').textContent = '';
    }
  }

  // ---------- الأوامر ----------
  function kickPlayer(roomCode, player) {
    if (!window.confirm('تطرد «' + player.name + '» من الأوضة؟ مش هيرجع على طول بنفس الاسم.')) return;
    api('/admin/api/kick', { method: 'POST', body: { roomCode: roomCode, playerId: player.id } })
      .then(function (res) { toast('اتطرد: ' + res.name); refresh(); })
      .catch(function (err) { toast(err.message); refresh(); });
  }

  function deleteMessage(roomCode, message) {
    if (!window.confirm('تحذف الرسالة دي من الشات؟')) return;
    api('/admin/api/messages/delete', { method: 'POST', body: { roomCode: roomCode, messageId: message.id } })
      .then(function () { toast('الرسالة اتشالت'); refresh(); })
      .catch(function (err) { toast(err.message); refresh(); });
  }

  function setKillSwitch(mode) {
    if (mode === 'full' && !window.confirm('توقف اللعب كله؟ كل الأوض هتتوقف لحد ما ترجّعها.')) return;
    api('/admin/api/killswitch', { method: 'POST', body: { mode: mode } })
      .then(function (res) { toast('بقى: ' + (KILL[res.mode] || KILL.off).label); refresh(); })
      .catch(function (err) { toast(err.message); });
  }

  Array.prototype.forEach.call(document.querySelectorAll('[data-mode]'), function (btn) {
    btn.addEventListener('click', function () { setKillSwitch(btn.getAttribute('data-mode')); });
  });

  $('reports-refresh').addEventListener('click', function () {
    api('/admin/api/reports?limit=100')
      .then(function (data) { renderReports(data); toast('البلاغات اتحدّثت'); })
      .catch(function (err) { toast(err.message); });
  });

  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible' && loggedIn) refresh();
  });

  // ---------- البداية ----------
  api('/admin/api/session')
    .then(function (res) { showDash(res.user, res.expiresAt); })
    .catch(function () { showLogin(''); });
})();
