// The player's DeoVR adapter (js/player/deovr.js): the library and per-video JSON formats mapped
// to player options, the encoding picked by display size, and `deovr://` links. Fixtures are made
// up here (example.com URLs); no DeoVR content is fetched or shipped.

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  parseDeoVR,
  deovrProjection,
  pickDeoVRSource,
  deovrToPlayer,
  loadDeoVR,
  resolveDeoVRUrl,
  looksLikeDeoVR,
} from '../js/player/deovr.js';
import { normalizePlayerOptions, resolveVrSource } from '../js/inline3d-player.js';

const VIDEO = {
  encodings: [
    {
      name: 'h264',
      videoSources: [
        { resolution: 1080, url: 'https://media.example.com/walk/walk_1080.mp4' },
        { resolution: 2160, url: 'https://media.example.com/walk/walk_2160.mp4' },
        { resolution: 2880, url: 'https://media.example.com/walk/walk_2880.mp4' },
        { resolution: 4096, url: 'https://media.example.com/walk/walk_4096.mp4' },
        { resolution: 5760, url: 'https://media.example.com/walk/walk_5760.mp4' },
      ],
    },
    { name: 'h265', videoSources: [{ resolution: 3840, url: 'hevc/walk_3840.mp4' }] },
  ],
  title: 'Forest walk',
  id: 17,
  videoLength: 312,
  is3d: true,
  screenType: 'dome',
  stereoMode: 'sbs',
  timeStamps: [
    { ts: 120, name: 'River' },
    { ts: 0, name: 'Start' },
  ],
  thumbnailUrl: 'thumbs/walk.jpg',
};

const LIBRARY = {
  scenes: [
    {
      name: 'Nature',
      list: [
        { title: 'Forest walk', videoLength: 312, thumbnailUrl: 'https://media.example.com/t/1.jpg', video_url: 'https://media.example.com/api/1.json' },
        { title: 'No link', videoLength: 10 },
      ],
    },
    { name: 'Empty' },
  ],
};

test('library: scenes and their entries (title, length, thumbnail, per-video JSON url)', () => {
  const lib = parseDeoVR(LIBRARY);
  assert.equal(lib.kind, 'library');
  assert.equal(lib.scenes.length, 2);
  assert.equal(lib.scenes[0].name, 'Nature');
  assert.deepEqual(lib.scenes[0].items, [
    { title: 'Forest walk', duration: 312, thumbnail: 'https://media.example.com/t/1.jpg', url: 'https://media.example.com/api/1.json' },
  ]);
  assert.deepEqual(lib.scenes[1].items, []);
});

test('video: projection, packing, chapters (sorted), poster and sources resolved against the document', () => {
  const v = parseDeoVR(JSON.stringify(VIDEO), { baseUrl: 'https://media.example.com/api/1.json' });
  assert.equal(v.kind, 'video');
  assert.equal(v.title, 'Forest walk');
  assert.equal(v.duration, 312);
  assert.equal(v.projection, 'equirect180');
  assert.equal(v.format, 'sbs');
  assert.deepEqual(v.chapters, [{ t: 0, name: 'Start' }, { t: 120, name: 'River' }]);
  assert.equal(v.poster, 'https://media.example.com/api/thumbs/walk.jpg');
  assert.equal(v.sources.length, 6);
  assert.equal(v.sources[5].url, 'https://media.example.com/api/hevc/walk_3840.mp4');
  assert.match(v.sources[5].type, /hvc1/);
  assert.deepEqual(v.unsupported, []);
});

test('screenType × stereoMode → projection, lens FOV and packing', () => {
  const t = (st, sm, is3d = true) => deovrProjection(st, sm, is3d);
  assert.deepEqual([t('flat', 'off', false).projection, t('flat', 'off', false).format], ['flat', 'mono']);
  assert.deepEqual([t('dome', 'sbs').projection, t('dome', 'sbs').format], ['equirect180', 'sbs']);
  assert.deepEqual([t('sphere', 'tb').projection, t('sphere', 'tb').format], ['equirect360', 'tb']);
  assert.deepEqual([t('sphere', 'off').projection, t('sphere', 'off').format], ['equirect360', 'mono']);
  assert.deepEqual([t('fisheye', 'sbs').projection, t('fisheye', 'sbs').fisheyeFovDeg], ['fisheye', 180]);
  assert.equal(t('mkx200', 'sbs').fisheyeFovDeg, 200);
  assert.equal(t('MKX220', 'sbs').fisheyeFovDeg, 220);
  assert.equal(t('vrca220', 'sbs').fisheyeFovDeg, 220);
  assert.equal(t('rf52', 'sbs').fisheyeFovDeg, 190);
  // is3d false wins over a stereoMode; a missing stereoMode on a 3D video is SBS.
  assert.equal(t('dome', 'sbs', false).format, 'mono');
  assert.equal(t('dome', undefined, true).format, 'sbs');
});

test('what the player does not handle is reported, never guessed silently', () => {
  const cuv = deovrProjection('rf52', 'cuv', true);
  assert.equal(cuv.format, 'sbs');
  assert.match(cuv.unsupported.join(), /cuv/);
  assert.match(deovrProjection('cubemap', 'sbs', true).unsupported.join(), /cubemap/);
  const hls = parseDeoVR({ title: 'Live', path: 'https://media.example.com/live/index.m3u8', screenType: 'dome', stereoMode: 'sbs', is3d: true });
  assert.equal(hls.sources.length, 0);
  assert.match(hls.unsupported.join(), /HLS/);
  const img = parseDeoVR({ title: 'Still', path: 'photo_180.jpg', screenType: 'dome', stereoMode: 'sbs', is3d: true });
  assert.match(img.unsupported.join(), /image/);
  assert.throws(() => parseDeoVR({ title: 'nothing' }), /neither a library/);
  assert.throws(() => parseDeoVR(null), TypeError);
});

test('encoding by display size: the smallest at or above the target, capped, playable first', () => {
  const v = parseDeoVR(VIDEO, { baseUrl: 'https://media.example.com/api/1.json' });
  assert.equal(pickDeoVRSource(v, { targetLines: 2000 }).resolution, 2160);
  assert.equal(pickDeoVRSource(v, { targetLines: 3000 }).resolution, 3840);
  // Above the cap (4096): the largest under it.
  assert.equal(pickDeoVRSource(v, { targetLines: 5000 }).resolution, 4096);
  assert.equal(pickDeoVRSource(v, { targetLines: 5000, maxLines: 8192 }).resolution, 5760);
  // A browser that refuses HEVC never gets the 3840 HEVC encode.
  const noHevc = (type) => (/hvc1/.test(type) ? '' : 'maybe');
  assert.equal(pickDeoVRSource(v, { targetLines: 3000, canPlayType: noHevc }).resolution, 4096);
});

test('deovrToPlayer: addPlayer arguments; a spherical source asks for ~1.67× the panel height', () => {
  const v = parseDeoVR(VIDEO, { baseUrl: 'https://media.example.com/api/1.json' });
  // A 2400-line panel: 4000 lines wanted for VR → 4096 (the 3840 HEVC is refused here).
  const r = deovrToPlayer(v, { pixelHeight: 2400, canPlayType: (t) => (/hvc1/.test(t) ? '' : 'probably') });
  assert.equal(r.src, 'https://media.example.com/walk/walk_4096.mp4');
  assert.deepEqual(r.options, { projection: 'equirect180', format: 'sbs', title: 'Forest walk', poster: 'https://media.example.com/api/thumbs/walk.jpg' });
  assert.equal(r.chapters.length, 2);
  // The options are the player's own: the projection resolves as an explicit one would.
  const vr = resolveVrSource(normalizePlayerOptions(r.options), r.src);
  assert.deepEqual([vr.projection, vr.layout], ['equirect180', 'sbs']);
  const fish = deovrToPlayer(parseDeoVR({ ...VIDEO, screenType: 'mkx200' }));
  assert.equal(fish.options.fisheyeFovDeg, 200);
  const flat = deovrToPlayer(parseDeoVR({ ...VIDEO, screenType: 'flat', stereoMode: 'off', is3d: false }), { pixelHeight: 2000 });
  assert.equal(flat.options.projection, 'flat');
  assert.equal(flat.source.resolution, 2160); // flat: the panel height itself
  assert.throws(() => deovrToPlayer(parseDeoVR(LIBRARY)), TypeError);
});

test('deovr:// links and loadDeoVR (with an injected fetch)', async () => {
  assert.equal(resolveDeoVRUrl('deovr://https://media.example.com/api/1.json'), 'https://media.example.com/api/1.json');
  assert.equal(resolveDeoVRUrl('DEOVR://media.example.com/api/1.json'), 'https://media.example.com/api/1.json');
  assert.equal(resolveDeoVRUrl('https://x.example/a.json'), 'https://x.example/a.json');
  assert.ok(looksLikeDeoVR('deovr://https://x.example/a'));
  assert.ok(looksLikeDeoVR('https://x.example/lib.json?x=1'));
  assert.ok(!looksLikeDeoVR('https://x.example/walk_180_LR.mp4'));
  const seen = [];
  const fetch = async (u) => {
    seen.push(u);
    return { ok: true, status: 200, json: async () => VIDEO };
  };
  const v = await loadDeoVR('deovr://https://media.example.com/api/1.json', { fetch });
  assert.deepEqual(seen, ['https://media.example.com/api/1.json']);
  assert.equal(v.poster, 'https://media.example.com/api/thumbs/walk.jpg');
  await assert.rejects(loadDeoVR('https://x.example/404.json', { fetch: async () => ({ ok: false, status: 404 }) }), /404/);
});
