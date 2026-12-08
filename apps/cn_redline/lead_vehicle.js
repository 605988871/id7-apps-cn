'use strict';
/**
 * lead_vehicle.js - the vehicle ahead, from de.bmw.dass.GapVehicleAhead (read-only SOME/IP).
 *
 * Ported from Hyperionism/idrive7-cockpit-plus (GPL-3.0), apps/id7_cockpit_plus/signals.js
 * LeadVehicleTracker (v0.9.24). The car reports distance; the closing speed is the smoothed
 * derivative of that distance. Both the upstream time-headway and the closing-speed calculations
 * are kept commented out (the HUD shows only the gap distance).
 *
 *   const lead = LeadVehicle.start();
 *   merged['de.bmw.dass.GapVehicleAhead'] = lead.handlers();   // main.js's signal watch
 *   lead.value(car.data().speed) -> { active, gapM, headwaySec (null), relSpeedKmh (null), ... }
 *
 * No target, a new object ID, or data older than LEAD_STALE_MS clears the reading. Nothing here
 * writes to the car: the three events are subscribed read-only.
 */
const LEAD_STALE_MS = 2500;
const IFACE = 'de.bmw.dass.GapVehicleAhead';

class LeadVehicleTracker {
    constructor(onSeen) { this.onSeen = onSeen; this.reset(); }

    reset() {
        this.objId = null;
        this.gapM = null;
        this.relSpeedKmh = null;
        this.vehType = null;
        this.status = 'idle';
        this.rawGap8 = null;
        this.rawGapX = null;
        this.rawSpeedX = null;
        this.lastValidMs = 0;
        this._refGapM = null;
        this._refMs = 0;
    }

    _clearTarget(reason) {
        this.gapM = null;
        this.relSpeedKmh = null;
        this.lastValidMs = 0;
        this._refGapM = null;
        this._refMs = 0;
        this.status = reason || 'none';
    }

    _updateDistance(gapM, objId, nowMs) {
        if (typeof gapM !== 'number' || !isFinite(gapM) || gapM < 0.4 || gapM > 260) return;
        // Relative speed is disabled: the upstream closing-speed calculation is kept below,
        // commented out so it can be restored without re-deriving the smoothing.
        /*
        const sameObj = (objId === null || this.objId === null || objId === this.objId);
        if (!sameObj) {
            this.relSpeedKmh = null;
            this._refGapM = gapM;
            this._refMs = nowMs;
        } else if (this._refGapM !== null && this._refMs > 0) {
            const dtMs = nowMs - this._refMs;
            if (dtMs >= 240 && dtMs <= 2200) {
                const instKmh = ((gapM - this._refGapM) / (dtMs / 1000)) * 3.6;
                if (isFinite(instKmh) && Math.abs(instKmh) <= 140) {
                    this.relSpeedKmh = this.relSpeedKmh === null
                        ? instKmh
                        : (this.relSpeedKmh * 0.62 + instKmh * 0.38);
                }
                this._refGapM = gapM;
                this._refMs = nowMs;
            } else if (dtMs > 2200 || dtMs < 0) {
                this._refGapM = gapM;
                this._refMs = nowMs;
            }
        } else {
            this._refGapM = gapM;
            this._refMs = nowMs;
        }
        */
        if (objId !== null) this.objId = objId;
        this.gapM = gapM;
        this.lastValidMs = nowMs;
        // a real reading is what makes the HUD switch appear (hudHeadwaySeen, like tyres.js)
        if (this.onSeen) this.onSeen();
    }

    feedGapAhead(v, nowMs) {
        if (!v || typeof v !== 'object') return;
        const now = typeof nowMs === 'number' ? nowMs : Date.now();
        const st = v.statusMeasurementVehicleDrivingAhead;
        const g8 = v.gapVehicleDrivingAhead;
        if (typeof g8 === 'number') this.rawGap8 = g8;
        const vt = v.vehicleTypeVehicleDrivingAhead;
        if (vt !== undefined && vt !== null) this.vehType = String(vt);

        const isNoTarget = st === 0 || st === 'KEIN_ELEMENT_GEMESSEN' ||
            (typeof st === 'string' && /KEIN_ELEMENT|UNGUELTIG|FEHLER/.test(st)) ||
            (typeof st === 'number' && st >= 5);
        if (isNoTarget) {
            // a high-rate DataFrontVehicle object seen in the last 600 ms wins over a low-rate "no target"
            if (now - this.lastValidMs > 600 || this.rawGapX === null || this.rawGapX >= 4090) {
                this._clearTarget(String(st));
            }
            return;
        }

        const isMeasured = st === 1 || st === 2 || st === 3 || st === 4 ||
            (typeof st === 'string' && /ELEMENT.*GEMESSEN|ELEMENT_PRAEDIZIERT/.test(st));
        if (isMeasured) {
            this.status = String(st);
            const hasFreshFrontX = this.rawGapX !== null && this.rawGapX > 0 && this.rawGapX < 4090 && (now - this.lastValidMs < 900);
            if (!hasFreshFrontX && typeof g8 === 'number' && g8 > 0 && g8 < 250) {
                this._updateDistance(g8, this.objId, now);
            }
        }
    }

    feedDataFront(v, nowMs) {
        if (!v || typeof v !== 'object') return;
        const now = typeof nowMs === 'number' ? nowMs : Date.now();
        const q = v.qualifierEventDataFunctionFrontVehicle;
        const oid = typeof v.frontVehicleObjectID === 'number' ? v.frontVehicleObjectID : null;
        const gx = typeof v.frontVehicleGapX === 'number' ? v.frontVehicleGapX : null;
        const sx = typeof v.frontVehicleSpeedX === 'number' ? v.frontVehicleSpeedX : null;

        if (gx !== null) this.rawGapX = gx;
        if (sx !== null) this.rawSpeedX = sx;   // diagnostic only: not used for closing speed

        const qInvalid = q === 2 || q === 15 ||
            (typeof q === 'string' && /NOT_AVAILABLE|UNBEFUELLT|INVALID/.test(q));
        if (qInvalid || (oid !== null && oid >= 250) || (gx !== null && (gx <= 0 || gx >= 4090))) {
            this._clearTarget(qInvalid ? String(q) : 'no_obj');
            return;
        }

        if (gx !== null && gx > 0 && gx < 4090) {
            this.status = q !== undefined ? String(q) : 'front_ok';
            this._updateDistance(gx * 0.0625, oid, now);
        }
    }

    feedDataFrontExt(v) {
        if (!v || typeof v !== 'object') return;
        const ot = v.frontVehicleExtendedObjectType;
        if (ot !== undefined && ot !== null && ot !== 0 && ot !== 'KEIN_OBJEKT' && ot !== 'SIGNAL_UNBEFUELLT') {
            this.vehType = String(ot);
        }
    }

    snapshot(egoSpeedKmh, nowMs) {
        const now = typeof nowMs === 'number' ? nowMs : Date.now();
        const active = this.gapM !== null && this.lastValidMs > 0 && (now - this.lastValidMs <= LEAD_STALE_MS);
        const base = {
            active: active,
            gapM: active ? this.gapM : null,
            headwaySec: null,
            relSpeedKmh: null,   // disabled: only the gap distance is shown
            objId: this.objId,
            vehType: this.vehType,
            rawGap8: this.rawGap8,
            rawGapX: this.rawGapX,
            rawSpeedX: this.rawSpeedX,
            status: this.status,
        };
        if (!active) return base;
        // Time headway is disabled: only the gap distance is shown on the HUD.
        // Kept commented out so it can be restored without re-deriving the formula.
        // const spd = (typeof egoSpeedKmh === 'number' && isFinite(egoSpeedKmh)) ? egoSpeedKmh : 0;
        // // below 12 km/h the quotient is noise (9.9 s at walking pace): leave it out
        // if (spd >= 12) {
        //     const rawHw = this.gapM / (spd / 3.6);
        //     if (isFinite(rawHw) && rawHw > 0) base.headwaySec = Math.max(0.1, Math.min(9.9, rawHw));
        // }
        return base;
    }
}

/** Live reader: handlers to merge into main.js's single watch per interface, and a snapshot for the HUD. */
function start(opts) {
    const o = opts || {};
    const seen = () => {
        if (o.settings && o.settings.get('hudHeadwaySeen') !== true) o.settings.set('hudHeadwaySeen', true);
    };
    const tracker = new LeadVehicleTracker(seen);
    const handlers = {};
    handlers[IFACE] = {
        GapVehicleDrivingAhead: (v) => tracker.feedGapAhead(v),
        DataFrontVehicle: (v) => tracker.feedDataFront(v),
        DataFrontVehicleExtended: (v) => tracker.feedDataFrontExt(v),
    };
    return {
        handlers: () => handlers,
        value: (kmh) => tracker.snapshot(kmh),
        seen: () => !!(o.settings && o.settings.get('hudHeadwaySeen') === true),
        tracker: tracker,
    };
}

module.exports = { start, LeadVehicleTracker, LEAD_STALE_MS, IFACE };
