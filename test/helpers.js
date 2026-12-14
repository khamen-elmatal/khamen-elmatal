'use strict';

// أدوات مشتركة للاختبارات: io وهمي، socket وهمي، وإعدادات أوض صغيرة.

const os = require('os');
const path = require('path');
const { Rooms } = require('../src/rooms');

let fileSeq = 0;

function fakeIo() {
  const sent = [];
  return {
    sent,
    to: (target) => ({
      emit: (event, payload) => sent.push({ target, event, payload }),
    }),
    last(event) {
      const list = event ? sent.filter((s) => s.event === event) : sent;
      return list.length ? list[list.length - 1].payload : null;
    },
    toTarget(target) {
      return sent.filter((s) => s.target === target);
    },
  };
}

function fakeSocket(id) {
  const notices = [];
  const socket = {
    id,
    data: {},
    joined: [],
    notices,
    join(code) { socket.joined.push(code); },
    emit(event, payload) {
      if (event === 'notice') notices.push(payload);
    },
  };
  return socket;
}

function tempReportLog() {
  fileSeq += 1;
  return path.join(os.tmpdir(), `khamen-reports-${process.pid}-${fileSeq}.jsonl`);
}

function makeRooms(overrides) {
  const io = fakeIo();
  const config = Object.assign({
    TOTAL_ROUNDS: 2,
    ROUND_SECONDS: 0.4,
    ROUND_PAUSE_MS: 60,
    POINTS_PER_WIN: 100,
    MIN_PLAYERS: 2,
    MAX_PLAYERS: 6,
    AUTO_START_MS: 20,
    CHAT_MAX_IN_WINDOW: 5,
    CHAT_WINDOW_MS: 10000,
    CHAT_LIMIT: 50,
    IDLE_ROOM_MS: 0,
    SHUFFLE: false,
    REPORT_LOG: tempReportLog(),
  }, overrides || {});
  const rooms = new Rooms({ io, config });
  return { rooms, io, config };
}

function ackOf(fn) {
  let out;
  fn((res) => { out = res; });
  return out;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(check, label, timeout = 4000) {
  const started = Date.now();
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() - started > timeout) throw new Error(`مستنيت كتير: ${label}`);
    await sleep(10);
  }
}

module.exports = { fakeIo, fakeSocket, makeRooms, ackOf, sleep, waitFor, tempReportLog };
