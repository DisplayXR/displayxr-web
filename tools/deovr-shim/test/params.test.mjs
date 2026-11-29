import test from 'node:test';
import assert from 'node:assert/strict';
import { planFromParams, planFromTitle, videoIdFromUrl, harvestParams, planLabel } from '../params.js';

test('deovr.com projectionParams', () => {
  assert.deepEqual(planFromParams({ format: 2, projection: 0, viewAngle: 180 }), { projection: 'equirect180', layout: 'sbs', fisheyeFovDeg: 0, decidedBy: 'deovr.com projectionParams' });
  assert.equal(planFromParams({ format: 0, projection: 0, viewAngle: 360 }).projection, 'equirect360');
  assert.equal(planFromParams({ format: 0, projection: 0, viewAngle: 360 }).layout, 'mono');
  const fish = planFromParams({ format: 2, projection: 1, viewAngle: 190 });
  assert.equal(fish.projection, 'fisheye');
  assert.equal(fish.fisheyeFovDeg, 190);
  assert.equal(planFromParams({ format: 1, projection: 0, viewAngle: 360 }).layout, 'tb');
  assert.deepEqual([planFromParams({ format: 2, projection: 2 }).projection, planFromParams({ format: 2, projection: 2 }).layout], ['flat', 'sbs']);
  assert.equal(planFromParams({ format: 0, projection: 2 }).layout, 'mono');
  assert.equal(planFromParams({}), null);
  assert.equal(planFromParams(null), null);
});

test('title fallback', () => {
  assert.equal(planFromTitle('Schifffahrt Kiel (VR180 3D)', 2).projection, 'equirect180');
  assert.equal(planFromTitle('Schifffahrt Kiel (VR180 3D)', 2).layout, 'sbs');
  assert.equal(planFromTitle('TITANIC VR 360', 2).layout, 'mono');
  assert.equal(planFromTitle('TITANIC VR 360', 1).layout, 'tb');
  assert.equal(planFromTitle('Canon RF52 walk', 2).fisheyeFovDeg, 190);
  assert.equal(planFromTitle('Some 3D movie SBS', 32 / 9).projection, 'flat');
  assert.equal(planFromTitle('Some 3D movie SBS', 32 / 9).layout, 'sbs');
  assert.equal(planFromTitle('A walk in the park', 16 / 9).layout, 'mono');
  assert.equal(planFromTitle('A walk in the park', 2).projection, 'equirect180');
  assert.equal(planLabel(planFromTitle('A walk', 2)), 'VR180 · side by side');
});

test('video id from the CDN url', () => {
  assert.equal(videoIdFromUrl('https://cdn-vr.deovr.com/full_videos_app/h265/143797_2160p.mp4?Expires=1&Signature=x'), '143797');
  assert.equal(videoIdFromUrl('https://cdn-vr.deovr.com/preview/14x1/143797_300p.mp4'), '143797');
  assert.equal(videoIdFromUrl('https://example.com/a.mp4'), null);
});

test('harvest the page data shapes (seroval $R, nested, cycles)', () => {
  const media = { id: '143797', title: 'Ship (VR180 3D)', projectionParams: { format: 2, viewAngle: 180, projection: 0 } };
  const related = [{ id: '143142', projectionParams: { format: 0, projection: 0, viewAngle: 360 } }];
  const R = [{ media }, related, { l: { nested: { deeper: media } } }];
  R.push(R); // a cycle
  const m = harvestParams(R, new Map());
  assert.equal(m.size, 2);
  assert.equal(m.get('143797').title, 'Ship (VR180 3D)');
  assert.equal(m.get('143142').pp.viewAngle, 360);
});

test('the open video from the serialized page text', async () => {
  const { paramsFromScriptText } = await import('../params.js');
  const text = 'l:$R[28]={media:$R[29]={id:"143797",label:"x",status:6,mediaType:"video",title:"Ship \u0026 sea (VR180 3D)",projectionParams:$R[42]={format:2,viewAngle:180,projection:0},shortLink:"4ex5mo"},related:[{id:"143142",mediaType:"video",projectionParams:$R[50]={format:0,projection:0,viewAngle:360}}]}';
  const hit = paramsFromScriptText(text, '143797');
  assert.deepEqual(hit.pp, { format: 2, viewAngle: 180, projection: 0 });
  assert.equal(hit.title, 'Ship & sea (VR180 3D)');
  assert.equal(paramsFromScriptText(text, '143142').pp.viewAngle, 360);
  assert.equal(paramsFromScriptText(text, '999'), null);
});

test('a fisheye record with nested lens corrections', async () => {
  const { paramsFromScriptText } = await import('../params.js');
  const text = '$R[30]={id:"143732",mediaType:"video",title:"VR190 3D 8K",projectionParams:$R[42]={format:2,viewAngle:190,projection:1,lensCorrections:$R[43]=[$R[44]={ts:0,k:$R[45]=[189,0,0,0,0],c:$R[46]=[0.25,0.5]}]},shortLink:"legg27"}';
  assert.deepEqual(paramsFromScriptText(text, '143732').pp, { format: 2, viewAngle: 190, projection: 1 });
});
