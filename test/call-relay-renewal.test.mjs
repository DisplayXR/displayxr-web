// Relay (TURN) credentials expire during a call: the server's `turn` message, the adapter's
// renewIceServers(), and the transport that moves a relayed pair to fresh credentials in time.

import test from 'node:test';
import assert from 'node:assert/strict';

import { MeshTransport, DEFAULT_ICE_SERVERS } from '../js/call/transport.js';
import { usesOwnRelay, selectedPath } from '../js/call/wire.js';
import { dxrSignaling } from '../js/call/signaling.js';
import { newRoomId } from '../js/inline3d-call.js';
import { startDevServer } from '../signaling/dev-server.mjs';
import { Room } from '../signaling/room.mjs';

const ice = (n) => [{ urls: 'turn:x', username: `u${n}`, credential: 'c' }];
const settle = async () => {
  for (let i = 0; i < 30; i++) await Promise.resolve();
};
const report = (local, remote = 'host') =>
  new Map([
    ['T', { id: 'T', type: 'transport', selectedCandidatePairId: 'P' }],
    ['P', { id: 'P', type: 'candidate-pair', localCandidateId: 'L', remoteCandidateId: 'R' }],
    ['L', { id: 'L', type: 'local-candidate', candidateType: local }],
    ['R', { id: 'R', type: 'remote-candidate', candidateType: remote }],
  ]);

class PC {
  constructor(cfg) {
    this.cfg = cfg;
    this.connectionState = 'new';
    this.signalingState = 'stable';
    this.remoteDescription = this.localDescription = null;
    this.offers = [];
    this.candidates = [];
    this.path = 'relay';
  }
  createDataChannel() {
    return { close() {}, send() {} };
  }
  addTransceiver(k) {
    return { receiver: { track: { kind: typeof k === 'string' ? k : k.kind } }, sender: { track: null }, setCodecPreferences() {} };
  }
  getTransceivers() {
    return [];
  }
  getSenders() {
    return [];
  }
  setConfiguration(cfg) {
    this.cfg = cfg;
  }
  async getStats() {
    return report(this.path);
  }
  async createOffer(o) {
    this.offers.push({ iceRestart: !!o?.iceRestart, user: this.cfg.iceServers.at(-1).username });
    return { type: 'offer', sdp: 'v=0\r\n' };
  }
  async createAnswer() {
    this.answeredWith = this.cfg.iceServers.at(-1).username;
    return { type: 'answer', sdp: 'v=0\r\n' };
  }
  async setLocalDescription(d) {
    this.localDescription = d;
    this.signalingState = d.type === 'offer' ? 'have-local-offer' : 'stable';
  }
  async setRemoteDescription(d) {
    this.remoteDescription = d;
    this.signalingState = d.type === 'offer' ? 'have-remote-offer' : 'stable';
  }
  async addIceCandidate(c) {
    this.candidates.push(c);
  }
  close() {
    this.connectionState = 'closed';
  }
}

/** One transport with one peer, connected; mocked time. `id` aa… offers, zz… answers. */
async function connected(t, { id = 'aa000000', ttl = 600, iceServers, renew, path = 'relay' } = {}) {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 1_000_000 });
  const sig = { sent: [], asked: 0, hooks: null };
  sig.join = async (room, hooks) => {
    sig.hooks = hooks;
    return {
      id: hooks.id,
      peers: ['mm111111'],
      iceServers: ice(0),
      turn: { status: 'ok', ttl },
      send: (to, data) => sig.sent.push(data),
      leave() {},
      renewIceServers: renew === null ? undefined : async () => (sig.asked++, renew ? renew(sig.asked) : { iceServers: ice(sig.asked), turn: { status: 'ok', ttl } }),
    };
  };
  const tr = new MeshTransport({ signaling: sig, id, maxPeers: 2, iceServers, RTCPeerConnection: PC });
  t.after(() => tr.stop());
  await tr.start({ room: 'r'.repeat(22), localStream: null });
  await settle();
  const rec = tr.peers.get('mm111111');
  if (rec.offerer) await sig.hooks.onSignal('mm111111', { kind: 'answer', gen: 1, sdp: 'v=0\r\n' });
  else await sig.hooks.onSignal('mm111111', { kind: 'offer', gen: 1, sdp: 'v=0\r\n' });
  await settle();
  rec.pc.path = path;
  rec.pc.connectionState = 'connected';
  rec.pc.onconnectionstatechange();
  const pass = async (ms) => {
    t.mock.timers.tick(ms);
    await settle();
  };
  return { tr, sig, rec, pc: rec.pc, pass };
}

test('selected pair: own relay is the LOCAL candidate only', () => {
  assert.equal(usesOwnRelay(report('relay')), true);
  assert.equal(usesOwnRelay(report('host', 'relay')), false);
  assert.equal(selectedPath(report('host', 'relay')).path, 'relay');
  assert.equal(usesOwnRelay(new Map()), false);
});

test('a relayed pair: fresh credentials two minutes before the end, then an ICE restart on the same connection; and again', async (t) => {
  const { sig, rec, pc, pass } = await connected(t);
  await pass(479_000);
  assert.equal(sig.asked, 0);
  await pass(2000);
  assert.equal(sig.asked, 1);
  assert.deepEqual(pc.offers.at(-1), { iceRestart: true, user: 'u1' });
  assert.equal(rec.pc, pc, 'no rebuild');
  assert.equal(rec.state, 'connected');
  await sig.hooks.onSignal('mm111111', { kind: 'answer', gen: 1, sdp: 'v=0\r\n' });
  await pass(481_000);
  assert.equal(sig.asked, 2);
  assert.deepEqual(pc.offers.at(-1), { iceRestart: true, user: 'u2' });
});

test('the answerer renews too, and asks the offerer for the restart', async (t) => {
  const { sig, pc, pass } = await connected(t, { id: 'zz000000' });
  await pass(481_000);
  assert.equal(sig.asked, 1);
  assert.equal(pc.cfg.iceServers.at(-1).username, 'u1');
  assert.deepEqual(sig.sent.at(-1), { kind: 'ice', gen: 1 });
});

test('the offerer answers `ice` with a restart; while an offer is out it waits for the answer', async (t) => {
  const { sig, pc } = await connected(t);
  const n = pc.offers.length;
  await sig.hooks.onSignal('mm111111', { kind: 'ice', gen: 0 });
  await settle();
  assert.equal(pc.offers.length, n, 'a stale generation is ignored');
  pc.signalingState = 'have-local-offer';
  await sig.hooks.onSignal('mm111111', { kind: 'ice', gen: 1 });
  await settle();
  assert.equal(pc.offers.length, n);
  await sig.hooks.onSignal('mm111111', { kind: 'answer', gen: 1, sdp: 'v=0\r\n' });
  await settle();
  assert.equal(pc.offers.length, n + 1);
  assert.equal(pc.offers.at(-1).iceRestart, true);
});

test('both sides relayed renew at the same moment: one offer at a time, never two', async (t) => {
  const { tr, rec, sig, pc } = await connected(t);
  const n = pc.offers.length;
  tr._moveRelay(rec); // ours, still being made when the far end's ask arrives
  const ask = sig.hooks.onSignal('mm111111', { kind: 'ice', gen: 1 });
  await ask;
  await settle();
  assert.equal(pc.offers.length, n + 1);
  await sig.hooks.onSignal('mm111111', { kind: 'answer', gen: 1, sdp: 'v=0\r\n' });
  await settle();
  assert.equal(pc.offers.length, n + 2, 'the far end gathers again with its own new credentials');
  assert.equal(pc.offers.at(-1).iceRestart, true);
});

test('a direct pair asks for nothing, until it has to gather again after the credentials expired', async (t) => {
  const { sig, pc, pass } = await connected(t, { path: 'srflx' });
  await pass(3_600_000);
  assert.equal(sig.asked, 0);
  assert.equal(pc.offers.length, 1);
  pc.connectionState = 'failed';
  pc.onconnectionstatechange();
  await settle();
  assert.equal(sig.asked, 1);
  assert.deepEqual(pc.offers.at(-1), { iceRestart: true, user: 'u1' });
});

test('an answerer with expired credentials renews before it answers; candidates wait meanwhile', async (t) => {
  let give;
  const { sig, pc, pass } = await connected(t, { id: 'zz000000', path: 'host', renew: () => new Promise((r) => (give = r)) });
  await pass(700_000);
  const offer = sig.hooks.onSignal('mm111111', { kind: 'offer', gen: 1, sdp: 'v=0\r\n' });
  await settle();
  await sig.hooks.onSignal('mm111111', { kind: 'candidate', gen: 1, candidate: { candidate: 'new' } });
  assert.equal(pc.candidates.length, 0);
  give({ iceServers: ice(7), turn: { status: 'ok', ttl: 600 } });
  await offer;
  await settle();
  assert.equal(pc.answeredWith, 'u7');
  assert.equal(pc.candidates.length, 1);
});

test('a refused renewal changes nothing and is asked again while there is time', async (t) => {
  const { sig, pc, pass } = await connected(t, { renew: (n) => (n === 1 ? { turn: { status: 'ok', reason: 'rate' } } : { iceServers: ice(n), turn: { status: 'ok', ttl: 600 } }) });
  await pass(481_000);
  assert.equal(sig.asked, 1);
  assert.equal(pc.offers.length, 1);
  assert.equal(pc.cfg.iceServers.at(-1).username, 'u0');
  await pass(32_000);
  assert.equal(sig.asked, 2);
  assert.deepEqual(pc.offers.at(-1), { iceRestart: true, user: 'u2' });
});

test('no renewal with the page\'s own iceServers, without a ttl, or with an adapter that cannot', async (t) => {
  for (const o of [{ iceServers: ice('page') }, { ttl: undefined }, { renew: null }]) {
    await t.test(JSON.stringify(Object.keys(o)), async (t2) => {
      const { sig, pc, pass } = await connected(t2, 'ttl' in o ? { renew: undefined, ttl: 0 } : o);
      await pass(3_600_000);
      assert.equal(sig.asked, 0);
      assert.equal(pc.offers.length, 1);
      assert.equal(pc.cfg.iceServers.at(-1).username, o.iceServers ? 'upage' : 'u0');
    });
  }
});

test('a re-join\'s new credentials reach the open connections', async (t) => {
  const { sig, pc, tr } = await connected(t);
  sig.hooks.onIceServers({ iceServers: ice(9), turn: { status: 'ok', ttl: 600 } });
  assert.deepEqual(pc.cfg.iceServers, [...DEFAULT_ICE_SERVERS, ...ice(9)]);
  assert.equal(tr.iceServers.at(-1).username, 'u9');
});

// ── server and adapter ───────────────────────────────────────────────────────────────────────

const hooks = (id) => ({ id, maxPeers: 4 });

test('dev server + adapter: renewIceServers() mints again, shares one request, and obeys the mint rate and the cap', async () => {
  let n = 0;
  const srv = await startDevServer({ port: 0, env: { ANON_MINTS_PER_HOUR: '2' }, turn: async () => ice(++n) });
  try {
    const s = await dxrSignaling(srv.url).join(newRoomId(), hooks('peerAAAA1'));
    assert.equal(s.iceServers[0].username, 'u1');
    const [a, b] = await Promise.all([s.renewIceServers(), s.renewIceServers()]);
    assert.equal(a, b);
    assert.equal(a.iceServers[0].username, 'u2');
    assert.deepEqual(a.turn, { status: 'ok', ttl: 600 });
    assert.deepEqual(await s.renewIceServers(), { iceServers: undefined, turn: { status: 'ok', reason: 'rate' } });
    srv.budget.setOverride(1e6);
    assert.equal((await s.renewIceServers()).turn.reason, 'cap');
    assert.equal(n, 2);
    s.leave();
    assert.equal(await s.renewIceServers(), null);
  } finally {
    await srv.close();
  }
});

test('adapter: a server from before `turn` answers bad-message: null, and it is not asked again', async () => {
  const sent = [];
  class WS {
    constructor() {
      this.readyState = 1;
      queueMicrotask(() => this.onopen());
    }
    send(s) {
      const m = JSON.parse(s);
      sent.push(m.t);
      const r = m.t === 'join' ? { t: 'welcome', id: m.id, peers: [], turn: { status: 'ok', ttl: 600 } } : { t: 'error', code: 'bad-message', message: 'unknown type "turn"' };
      queueMicrotask(() => this.onmessage({ data: JSON.stringify(r) }));
    }
    close() {}
  }
  const s = await dxrSignaling('ws://old', { WebSocket: WS }).join(newRoomId(), hooks('peerAAAA1'));
  assert.equal(await s.renewIceServers(), null);
  assert.equal(await s.renewIceServers(), null);
  assert.deepEqual(sent, ['join', 'turn']);
  s.leave();
});

test('Room: `turn` before a join is refused; without a relay it says so', async () => {
  const out = [];
  const conn = { send: (o) => out.push(o), close() {} };
  const r = new Room({});
  await r.onMessage(conn, '{"t":"turn"}');
  assert.equal(out[0].code, 'not-joined');
  await r.onMessage(conn, JSON.stringify({ t: 'join', room: newRoomId(), id: 'peerAAAA1' }));
  await r.onMessage(conn, '{"t":"turn"}');
  assert.deepEqual(out.at(-1), { t: 'turn', turn: { status: 'off', reason: 'unconfigured' } });
});
