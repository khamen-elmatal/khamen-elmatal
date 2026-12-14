'use strict';

const path = require('path');
const http = require('http');
const express = require('express');
const { Server } = require('socket.io');
const config = require('./src/config');
const { Rooms } = require('./src/rooms');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.static(path.join(__dirname, 'public')));

const rooms = new Rooms({ io, config });

app.get('/health', (req, res) => {
  res.json({ ok: true, rooms: rooms.size() });
});

// بيقبل الشكلين: emit('event', cb) و emit('event', payload, cb)
const ackOf = (args) => args.find((arg) => typeof arg === 'function');
const payloadOf = (args) => {
  const first = args[0];
  return first && typeof first === 'object' && typeof first !== 'function' ? first : {};
};

io.on('connection', (socket) => {
  // الدخول للعب العام — مفيش كود أوضة
  socket.on('match:find', (...args) => rooms.match(socket, payloadOf(args), ackOf(args)));

  socket.on('chat:guess', (text) => rooms.guess(socket, text));
  socket.on('chat:report', (...args) => rooms.report(socket, payloadOf(args), ackOf(args)));
  socket.on('player:block', (...args) => rooms.block(socket, payloadOf(args), ackOf(args)));
  socket.on('game:again', (...args) => rooms.again(socket, ackOf(args)));

  socket.on('disconnect', () => rooms.disconnect(socket));
});

server.listen(config.PORT, () => {
  console.log(`خمّن المثل شغالة على http://localhost:${config.PORT}`);
});

module.exports = { app, server, io, rooms };
