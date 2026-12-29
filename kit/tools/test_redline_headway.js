'use strict';

// Redline HUD lead vehicle readout (the Cockpit+ tracker port):
//   node kit/tools/test_redline_headway.js
// - the tracker: distance scaling, target changes, invalid qualifiers and stale data
//   (time headway and relative speed are both disabled);
// - the live reader sets hudHeadwaySeen on the first real gap;
// - readoutsFor: gap distance as the only value, no relative speed, no time headway,
//   imperial units and no readout when there is no target;
// - the HUD still draws, and app.json declares the signal, settings and translation.

const fs = require('fs');
const path = require('path');
const TH = require('./redline_test_harness');
const ROOT = TH.ROOT, APP = path.join(ROOT, 'apps', 'cn_redline');
TH.hookKit();
const Lead = require(path.join(APP, 'lead_vehicle'));
const Hud = require(path.join(APP, 'hud'));
const Draw = require(path.join(APP, 'hud-draw'));
const { Canvas } = require(path.join(ROOT, 'kit', 'runtime', 'canvas'));
const tally = TH.counter(), ok = tally.ok;

const FRONT = (id, gx, q, sx) => ({
    frontVehicleObjectID: id,
    frontVehicleGapX: gx,
    qualifierEventDataFunctionFrontVehicle: q === undefined ? 1 : q,
    frontVehicleSpeedX: sx,
});

/* ---------- the tracker ---------- */
{
    const t = new Lead.LeadVehicleTracker();
    t.feedDataFront(FRONT(7, 640, 1), 1000);                 // 640 * 0.0625 = 40 m
    let s = t.snapshot(72, 1000);
    ok(s.active && Math.abs(s.gapM - 40) < 0.01, 'gapX 640 reads as 40 m (' + s.gapM + ')');
    ok(s.headwaySec === null, 'time headway is disabled (always null)');

    t.feedDataFront(FRONT(7, 576, 1), 1400);                 // 36 m, 400 ms later
    s = t.snapshot(72, 1400);
    ok(s.relSpeedKmh === null, 'relative speed is disabled (always null)');
    ok(Math.abs(s.gapM - 36) < 0.01, 'the newer gap is used');

    t.feedDataFront(FRONT(9, 800, 1), 1800);                 // a new object
    s = t.snapshot(72, 1800);
    ok(Math.abs(s.gapM - 50) < 0.01, 'the newer gap is used after a new object');
    ok(!t.snapshot(72, 1800 + Lead.LEAD_STALE_MS + 1).active, 'no target after 2.5 s without data');
}
{
    const t = new Lead.LeadVehicleTracker();
    t.feedDataFront(FRONT(1, 640, 1), 1000);
    t.feedDataFront(FRONT(1, 640, 2), 1100);                 // qualifier 2: not available
    ok(!t.snapshot(72, 1100).active, 'qualifier 2 clears the target');
    t.feedDataFront(FRONT(1, 4090, 1), 1200);
    ok(!t.snapshot(72, 1200).active, 'gapX 4090 clears the target');
    t.feedDataFront(FRONT(250, 640, 1), 1300);
    ok(!t.snapshot(72, 1300).active, 'object ID 250 clears the target');
    const lowRate = new Lead.LeadVehicleTracker();
    lowRate.feedGapAhead({ statusMeasurementVehicleDrivingAhead: 1, gapVehicleDrivingAhead: 25 }, 1000);
    ok(Math.abs(lowRate.snapshot(90, 1000).gapM - 25) < 0.01, 'GapVehicleDrivingAhead is the low-rate fallback');
}
{
    let seen = 0, seenVal = false;
    const settings = { get: (k) => (k === 'hudHeadwaySeen' ? seenVal : false),
        set: (k, v) => { if (k === 'hudHeadwaySeen' && v === true) { seenVal = true; seen++; } } };
    const r = Lead.start({ settings: settings });
    const h = r.handlers()[Lead.IFACE];
    h.DataFrontVehicle(FRONT(4, 480, 1));
    ok(seen === 1, 'the first real gap sets hudHeadwaySeen once');
    h.DataFrontVehicle(FRONT(4, 448, 1));
    ok(seen === 1, 'later gaps do not set hudHeadwaySeen again');
    ok(r.value(60).active && typeof r.value(60).gapM === 'number', 'the live reader exposes a snapshot');
}

/* ---------- the readout ---------- */
const spec = JSON.parse(fs.readFileSync(path.join(APP, 'app.json'), 'utf8'));
const def = {}; spec.settings.forEach((s) => { if (s.key) def[s.key] = s.default; });
const settingsOf = (over) => ({ get: (k) => (over && k in over ? over[k] : def[k]) });
const oAll = Hud.optsFrom(settingsOf({ hudShowHeadway: true }));
// only the headway readout, so the four-item cap cannot hide it
const o = Object.assign({}, oAll, {
    headway: true, speed: false, rpm: false, boost: false, torque: false, power: false,
    throttle: false, g: false, limit: false, knock: false, fuel: false, oil: false,
    coolant: false, gearbox: false, outside: false, tyres: false, soc12: false,
    volt12: false, hvSoc: false, hvPower: false, hvBar: false, hvTemp: false, hvVolt: false,
});
const d = { rpm: 5000 }, sp = { rpm: 6000, cold: false };
const gapOf = (hw, opts) => Hud.readoutsFor(d, null, null, sp, opts || o, {}, hw)[0];
const live = { active: true, gapM: 36, headwaySec: null, relSpeedKmh: null };
{
    const it = gapOf(live);
    ok(!!it && it.label === 'GAP' && it.value === '36 m', 'gap distance is the only number (' + (it && it.value) + ')');
    ok(!it.sub, 'no relative speed line underneath');
    ok(it.tone === 'text', 'no headway warning colours now that time is gone');
    ok(/\d+ m$/.test(it.value), 'no time headway is displayed');
    const imp = gapOf(live, Object.assign({}, o, { mph: true }));
    ok(imp.value.indexOf('ft') >= 0, 'imperial units (' + imp.value + ')');
    const withRel = gapOf(Object.assign({}, live, { relSpeedKmh: -12 }));
    ok(withRel.value === '36 m' && !withRel.sub, 'even a relSpeedKmh in the snapshot is not displayed');
    ok(gapOf(Object.assign({}, live, { gapM: 2.36 })).value === '2.4 m', 'below 10 m shows one decimal (2.4 m)');
    ok(gapOf(Object.assign({}, live, { gapM: 0.4 })).value === '0.4 m', 'the closest valid gap keeps its decimal');
    ok(gapOf(Object.assign({}, live, { gapM: 5.04 })).value === '5.0 m', 'mid-range gaps keep one decimal (5.0 m)');
    ok(gapOf(Object.assign({}, live, { gapM: 9.96 })).value === '10.0 m', 'just under 10 m rounds to 10.0 m');
    ok(gapOf(Object.assign({}, live, { gapM: 10.04 })).value === '10 m', '10 m and above stay whole metres');
    ok(gapOf(Object.assign({}, live, { gapM: 2.36 }), Object.assign({}, o, { mph: true })).value === '7.7 ft',
        'imperial units also show one decimal below 10 m');
    ok(gapOf(Object.assign({}, live, { gapM: 9.96 }), Object.assign({}, o, { mph: true })).value === '32.7 ft',
        'imperial threshold matches 10 m');
    // calibration offset (hudGapOffset): displayed gap = raw gap - offset, floored at 0
    ok(Hud.optsFrom(settingsOf({ hudShowHeadway: true, hudGapOffset: 1.5 })).gapOffset === 1.5,
        'optsFrom reads the calibration offset');
    const oOff = Object.assign({}, o, { gapOffset: 1.5 });
    ok(Hud.optsFrom(settingsOf({ hudGapOffset: -1 })).gapOffset === 0, 'a negative offset is clamped to 0');
    ok(Hud.optsFrom(settingsOf({ hudGapOffset: 9 })).gapOffset === 3, 'an offset above 3 m is clamped to 3');
    ok(gapOf(Object.assign({}, live, { gapM: 36 }), oOff).value === '35 m',
        'the offset is subtracted from the displayed gap');
    ok(gapOf(Object.assign({}, live, { gapM: 3.4 }), oOff).value === '1.9 m',
        'the one-decimal threshold uses the calibrated distance');
    ok(gapOf(Object.assign({}, live, { gapM: 3.4 }), Object.assign({}, o, oOff, { mph: true })).value === '6.2 ft',
        'imperial units use the calibrated distance too');
    ok(gapOf(Object.assign({}, live, { gapM: 1.2 }), oOff).value === '0.0 m',
        'the displayed gap never goes below zero');
    ok(Hud.readoutsFor(d, null, null, sp, o, {}, { active: false }).length === 0, 'no target: no readout at all');
    ok(Hud.readoutsFor(d, null, null, sp, Object.assign({}, o, { headway: false }), {}, live).length === 0, 'the switch is off by default');
}

/* ---------- drawing and declarations ---------- */
{
    const mk = (it) => ({
        d: { rpm: 5200, gear: 3, stage: 'D' }, shift: 5550, redline: 6550, max: 8000, blink: false,
        down: 0, peak: 0, cue: { from: 4050, at: 5550, shift: false, limiter: false },
        readouts: it ? [it] : [], mode: null, opts: o,
    });
    const lit = (cv) => { let n = 0; for (let i = 3; i < cv.d.length; i += 4) if (cv.d[i]) n++; return n; };
    const drawn = new Canvas(Draw.IW, Draw.IH), blank = new Canvas(Draw.IW, Draw.IH);
    try {
        Draw.drawLayer(drawn, mk(gapOf(live)), 'fg');
        ok(lit(drawn) > lit(blank), 'the HUD draws the gap readout');
    } catch (e) { ok(false, 'the HUD draws the headway readout: ' + e.message); }
    const sig = spec.signals['de.bmw.dass.GapVehicleAhead'];
    ok(!!sig && sig.DataFrontVehicle === 's' && sig.GapVehicleDrivingAhead === 's' && sig.DataFrontVehicleExtended === 's',
        'app.json subscribes the three GapVehicleAhead events read-only');
    ok(!!sig._optional, 'the signal is optional (a car without ACC still accepts the app)');
    const keys = spec.settings.map((s) => s.key);
    ok(keys.indexOf('hudShowHeadway') >= 0 && keys.indexOf('hudHeadwaySeen') >= 0, 'the switch and the hidden seen flag are declared');
    const off = spec.settings.filter((s) => s.key === 'hudGapOffset')[0];
    ok(!!off && off.type === 'number' && off.default === 0 && off.hidden === true,
        'the calibration offset is a hidden numeric setting (no HMI drop-down rows)');
    const main = fs.readFileSync(path.join(APP, 'main.js'), 'utf8');
    ok(/gapOffsetSheet/.test(main) && /GAP_OFFSET_STEP = 0\.1/.test(main) && /GAP_OFFSET_MAX = 3/.test(main) &&
        /settingsRow\(\{ label: 'Lead vehicle gap offset'/.test(main),
        'the in-app settings have a -/+ stepper that changes the offset by 0.1 m up to 3 m');
    ['zh-CN', 'zh-TW'].forEach((lang) => {
        const tr = JSON.parse(fs.readFileSync(path.join(ROOT, 'kit', 'runtime', 'locales', lang + '.json'), 'utf8'));
        ok(!!tr['Lead vehicle gap'], lang + ' translates the switch');
    });
    const zh = JSON.parse(fs.readFileSync(path.join(ROOT, 'kit', 'runtime', 'locales', 'zh-CN.json'), 'utf8'));
    ok(!!zh['Lead vehicle gap offset'], 'zh-CN translates the calibration offset');
}

console.log(tally.fails ? 'FAILED ' + tally.fails + '/' + tally.checks : 'PASS ' + tally.checks + ' checks');
process.exitCode = tally.fails ? 1 : 0;
