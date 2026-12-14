/* خمّن المثل — واجهة اللاعب (Socket.IO) */
(function () {
  'use strict';

  var socket = io();
  var $ = function (id) { return document.getElementById(id); };
  var store = window.sessionStorage;
  var local = window.localStorage;

  var AR_DIGITS = '٠١٢٣٤٥٦٧٨٩';
  function ar(n) {
    return String(n == null ? '' : n).replace(/[0-9]/g, function (d) { return AR_DIGITS[+d]; });
  }

  var myName = store.getItem('khamen:name') || '';
  // معرّف ثابت للاعب على الجهاز ده: بيمنع إن حد تمنعه يطابقك تاني
  var clientId = local.getItem('khamen:client') || '';
  if (!clientId) {
    clientId = 'p-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
    local.setItem('khamen:client', clientId);
  }

  var state = null;
  var ticker = null;
  var toastTimer = null;
  var lastChatKey = '';
  var reported = {};      // رسايل بلّغت عنها (عشان الزرار يبان «اتبعت»)
  var reportedVersion = 0;
  var armedBlock = null;  // اللاعب اللي مستني تأكيد «امنع»
  var armedTimer = null;
  var everConnected = false;

  // ---------- التنقل بين الشاشات ----------
  function setView(id) {
    var views = document.querySelectorAll('.view');
    for (var i = 0; i < views.length; i++) {
      views[i].classList.toggle('active', views[i].id === id);
    }
  }

  function showError(msg) { $('join-error').textContent = msg || ''; }

  function toast(msg, ms) {
    var box = $('toast');
    box.textContent = msg || '';
    box.classList.add('show');
    // بنرفع الشات شوية عشان الرسالة القصيرة ماتغطّيش آخر رسالة
    document.body.classList.add('toast-open');
    var chat = $('chat');
    if (chat) chat.scrollTop = chat.scrollHeight;
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      box.classList.remove('show');
      document.body.classList.remove('toast-open');
    }, ms || 3400);
  }

  // ---------- الدخول ----------
  function readName() {
    var name = ($('name-input').value || '').trim();
    if (!name) { showError('اكتب اسمك الأول'); $('name-input').focus(); return null; }
    return name;
  }

  function findMatch(name) {
    socket.emit('match:find', { name: name, clientId: clientId }, function (res) {
      if (!res || !res.ok) {
        showError((res && res.error) || 'حصلت مشكلة، جرب تاني');
        setView('view-join');
        return;
      }
      myName = res.name || name;
      store.setItem('khamen:name', myName);
      showError('');
    });
  }

  $('join-form').addEventListener('submit', function (e) {
    e.preventDefault();
    var name = readName();
    if (!name) return;
    findMatch(name);
  });

  // ---------- الشات ----------
  $('guess-form').addEventListener('submit', function (e) {
    e.preventDefault();
    var input = $('guess-input');
    var text = (input.value || '').trim();
    if (!text) return;
    if (!state || state.phase !== 'playing' || state.paused) return;
    socket.emit('chat:guess', text);
    input.value = '';
    input.focus();
  });

  // زراير «بلّغ» و«امنع» جوه الشات (event delegation)
  $('chat').addEventListener('click', function (e) {
    var btn = e.target.closest ? e.target.closest('button[data-act]') : null;
    if (!btn) return;
    var act = btn.getAttribute('data-act');

    if (act === 'report') {
      var messageId = btn.getAttribute('data-id');
      if (!messageId || reported[messageId]) return;
      socket.emit('chat:report', { messageId: messageId }, function (res) {
        if (res && res.ok) {
          reported[messageId] = true;
          reportedVersion += 1;
          renderChat();
        } else {
          toast((res && res.error) || 'مقدرناش نسجل البلاغ');
        }
      });
      return;
    }

    if (act === 'block') {
      var name = btn.getAttribute('data-name');
      if (!name) return;
      // ضغطة أولى بتسلّح الزرار، والتانية بتأكد — عشان مفيش بلوك بالغلط
      if (armedBlock !== name) {
        armedBlock = name;
        if (armedTimer) clearTimeout(armedTimer);
        armedTimer = setTimeout(function () { armedBlock = null; renderChat(); }, 4000);
        renderChat();
        return;
      }
      armedBlock = null;
      if (armedTimer) clearTimeout(armedTimer);
      socket.emit('player:block', { name: name }, function (res) {
        if (res && !res.ok) toast((res && res.error) || 'مقدرناش نمنع اللاعب');
        renderChat();
      });
    }
  });

  // ---------- الحالة ----------
  socket.on('state', function (next) {
    state = next;
    render();
  });

  socket.on('notice', function (payload) {
    if (!payload || !payload.text) return;
    toast(payload.text);
  });

  socket.on('connect', function () {
    // رجوع تلقائي بعد انقطاع الاتصال (مش أول دخول)
    if (everConnected && myName && !state) findMatch(myName);
    everConnected = true;
  });

  socket.on('disconnect', function () {
    state = null;
    lastChatKey = '';
    toast('الاتصال اتقطع… بنحاول نرجع');
  });

  $('again-btn').addEventListener('click', function () {
    socket.emit('game:again', function (res) {
      if (res && !res.ok) toast(res.error || '');
    });
  });

  function render() {
    if (!state) return;
    if (state.phase === 'lobby') {
      setView('view-wait');
      renderWait();
      return;
    }
    setView('view-game');
    renderGame();
  }

  function renderWait() {
    var count = state.playerCount || state.players.length;
    $('wait-count').textContent = ar(count);
    $('wait-max').textContent = ar(state.maxPlayers || 6);
    $('wait-hint').textContent = count < (state.minPlayers || 2)
      ? 'اللعبة هتبدأ لوحدها أول ما يبقى فيه لاعبين'
      : 'اللعبة هتبدأ حالًا…';

    var list = $('wait-players');
    list.innerHTML = '';
    state.players.forEach(function (p) {
      var li = document.createElement('li');
      var av = document.createElement('span');
      av.className = 'avatar';
      av.textContent = p.name.slice(0, 1);
      var nm = document.createElement('span');
      nm.textContent = p.name + (p.name === myName ? ' (أنت)' : '');
      li.appendChild(av);
      li.appendChild(nm);
      list.appendChild(li);
    });
  }

  function renderGame() {
    $('round-num').textContent = state.roundIndex;
    $('round-total').textContent = state.roundTotal;
    $('proverb').innerHTML = proverbHtml(state.prompt, state.answerLength);
    $('proverb-hint').textContent = state.hint || '';

    // kill switch: السيرفر بيقول إن اللعب واقف
    var pausedBanner = $('paused-banner');
    if (pausedBanner) pausedBanner.hidden = !state.paused;

    renderScores();
    renderChat();
    renderTimer();

    var roundOver = state.phase === 'roundEnd';
    $('overlay-round').classList.toggle('hidden', !roundOver);
    if (roundOver) renderRoundEnd();

    var finished = state.phase === 'finished';
    $('overlay-final').classList.toggle('hidden', !finished);
    if (finished) renderFinal();

    var composer = $('guess-form');
    var open = state.phase === 'playing' && !state.paused;
    composer.classList.toggle('off', !open);
    $('guess-input').placeholder = state.paused
      ? 'اللعبة متوقفة مؤقتًا…'
      : (open ? 'اكتب تخمينك هنا…' : 'استنى الجولة الجاية…');
    if (open) $('guess-input').focus();
  }

  // الفراغ: شرطة أفقية واحدة بعرض الكلمة المخفية (طولها جاي من السيرفر، مش الكلمة نفسها)
  function proverbHtml(prompt, answerLength) {
    if (!prompt) return '…';
    var safe = escapeHtml(prompt);
    var len = Math.max(2, Math.min(14, Number(answerLength) || 3));
    var width = (len * 0.62 + 1.15).toFixed(2);
    return safe.replace(/_{2,}/, '<span class="blank" style="width:' + width + 'em" aria-label="الكلمة الناقصة"></span>');
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }

  function renderScores() {
    var box = $('scores');
    box.innerHTML = '';
    state.players.forEach(function (p) {
      var chip = document.createElement('span');
      chip.className = 'score-chip' + (p.name === myName ? ' me' : '');
      var nm = document.createElement('span');
      nm.textContent = p.name;
      var pts = document.createElement('b');
      pts.textContent = p.score;
      chip.appendChild(nm);
      chip.appendChild(pts);
      box.appendChild(chip);
    });
  }

  function renderChat() {
    var chat = $('chat');
    var key = state.chat.map(function (m) { return m.id; }).join(',') + '|' + reportedVersion + '|' + (armedBlock || '');
    if (key === lastChatKey) return;
    lastChatKey = key;

    chat.innerHTML = '';
    if (!state.chat.length) {
      var empty = document.createElement('div');
      empty.className = 'empty-chat';
      empty.textContent = 'الشات فاضي… أول تخمين يفتح الجولة';
      chat.appendChild(empty);
      return;
    }

    state.chat.forEach(function (m) {
      if (m.kind === 'system') {
        var sys = document.createElement('div');
        sys.className = 'sys';
        sys.textContent = m.text;
        chat.appendChild(sys);
        return;
      }
      var mine = m.name === myName;
      var row = document.createElement('div');
      row.className = 'msg' + (mine ? ' own' : '') + (m.correct ? ' correct' : '');

      var who = document.createElement('span');
      who.className = 'who';
      who.textContent = mine ? 'أنت' : m.name;
      var text = document.createElement('span');
      text.className = 'text';
      text.textContent = m.text;
      row.appendChild(who);
      row.appendChild(text);

      // الإشراف: بلّغ على أي رسالة، وامنع اللاعب
      if (!mine) {
        var tools = document.createElement('div');
        tools.className = 'msg-tools';

        var reportBtn = document.createElement('button');
        reportBtn.type = 'button';
        reportBtn.className = 'msg-btn' + (reported[m.id] ? ' done' : '');
        reportBtn.setAttribute('data-act', 'report');
        reportBtn.setAttribute('data-id', m.id);
        reportBtn.textContent = reported[m.id] ? 'تم ✓' : 'بلّغ';
        tools.appendChild(reportBtn);

        var blockBtn = document.createElement('button');
        blockBtn.type = 'button';
        blockBtn.className = 'msg-btn' + (armedBlock === m.name ? ' armed' : '');
        blockBtn.setAttribute('data-act', 'block');
        blockBtn.setAttribute('data-name', m.name);
        blockBtn.textContent = armedBlock === m.name ? 'متأكد؟' : 'امنع';
        tools.appendChild(blockBtn);

        row.appendChild(tools);
      }

      chat.appendChild(row);
    });
    chat.scrollTop = chat.scrollHeight;
  }

  function renderTimer() {
    if (ticker) { clearInterval(ticker); ticker = null; }
    // واللعب واقف العداد بيسيب آخر رقم زي ما هو بدل ما ينزل لصفر
    if (state.phase !== 'playing' || !state.endsAt || state.paused) {
      $('timer').classList.remove('low');
      $('progress-bar').classList.remove('low');
      return;
    }
    var total = state.roundSeconds * 1000;
    var paint = function () {
      var left = Math.max(0, state.endsAt - Date.now());
      var secs = Math.ceil(left / 1000);
      $('timer-num').textContent = secs;
      var ratio = Math.max(0, Math.min(1, left / total));
      $('progress-bar').style.width = (ratio * 100).toFixed(1) + '%';
      var low = secs <= 10;
      $('timer').classList.toggle('low', low);
      $('progress-bar').classList.toggle('low', low);
    };
    paint();
    ticker = setInterval(paint, 200);
  }

  function highlightAnswer(full, answer) {
    var safeFull = escapeHtml(full || '');
    if (!answer) return safeFull;
    var safeAnswer = escapeHtml(answer);
    var idx = safeFull.indexOf(safeAnswer);
    if (idx === -1) return safeFull;
    return safeFull.slice(0, idx) + '<mark>' + safeAnswer + '</mark>' + safeFull.slice(idx + safeAnswer.length);
  }

  function renderRoundEnd() {
    var won = !!state.winner;
    $('badge-win').hidden = !won;
    $('badge-time').hidden = won;
    $('round-title').textContent = won ? 'الفايز: ' + state.winner : 'محدش عرف الإجابة';
    $('round-full').innerHTML = highlightAnswer(state.full, state.answer);

    var box = $('round-guesses');
    box.innerHTML = '';
    (state.guesses || []).forEach(function (g) {
      var row = document.createElement('div');
      row.className = 'guess-row' + (g.correct ? ' correct' : '');
      var nm = document.createElement('span');
      nm.className = 'g-name';
      nm.textContent = g.name;
      var tx = document.createElement('span');
      tx.className = 'g-text';
      tx.textContent = g.text;
      row.appendChild(nm);
      row.appendChild(tx);
      box.appendChild(row);
    });

    $('round-next').textContent = state.roundIndex >= state.roundTotal
      ? 'استنى الترتيب النهائي…'
      : 'الجولة الجاية بعد ٣ ثواني…';
  }

  function renderFinal() {
    var board = $('final-board');
    board.innerHTML = '';
    state.players.forEach(function (p, i) {
      var li = document.createElement('li');
      li.className = ['first', 'second', 'third'][i] || '';
      var rank = document.createElement('span');
      rank.className = 'rank';
      rank.textContent = String(i + 1);
      var nm = document.createElement('span');
      nm.textContent = p.name + (p.name === myName ? ' (أنت)' : '');
      var pts = document.createElement('span');
      pts.className = 'pts';
      pts.innerHTML = p.score + ' <small>نقطة</small>';
      li.appendChild(rank);
      li.appendChild(nm);
      li.appendChild(pts);
      board.appendChild(li);
    });
  }

  // مدخل مخفي للأدمن: ضغطة طويلة على اللوجو في شاشة الدخول
  (function adminEntry() {
    var logo = $('join-logo');
    if (!logo) return;
    var pressTimer = null;
    var start = function () {
      clearTimeout(pressTimer);
      pressTimer = setTimeout(function () { window.location.href = '/admin'; }, 900);
    };
    var cancel = function () { clearTimeout(pressTimer); };
    logo.addEventListener('pointerdown', start);
    logo.addEventListener('pointerup', cancel);
    logo.addEventListener('pointerleave', cancel);
    logo.addEventListener('pointercancel', cancel);
    logo.addEventListener('contextmenu', function (e) { e.preventDefault(); });
  })();

  // اسم محفوظ من آخر مرة
  if (myName) $('name-input').value = myName;
})();
