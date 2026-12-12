import Toybox.Activity;
import Toybox.Application;
import Toybox.Graphics;
import Toybox.Lang;
import Toybox.System;
import Toybox.WatchUi;

// What it shows (bigger fields show more):
//   TACKY                      <- the ground here (colour chip; "ICE" when icy)
//   MUDDY in 400 m, 150 m long <- the next change within the look-ahead distance, and how long it lasts
//   [colour strip of the next 2 km]
// Where you are along the route: the course's distance-to-destination when you're navigating the course
// (so stops and detours don't throw it off), otherwise the ride's distance (start the ride at the route start).
class DirtTypeField extends WatchUi.DataField {
    const NAMES = ["FIRM", "TACKY", "SOFT", "MUDDY", "SLOPPY", "ROAD"];
    const SHORT = ["FRM", "TCK", "SFT", "MUD", "SLP", "RD"];
    // Same colours as the web app (js/model.js)
    const COLORS = [0xC9A227, 0x5FA83B, 0x2F9C95, 0x8A5A2B, 0x5B3A1E, 0x8E9196];
    const ICE_COLOR = 0xA9D4FF;

    var profile as Profile or Null = null;
    var aheadM as Float = 2000.0;
    var along as Float or Null = null;

    function initialize() {
        DataField.initialize();
        loadSettings();
    }

    function loadSettings() as Void {
        var s = "";
        var c1 = Application.Properties.getValue("code");
        var c2 = Application.Properties.getValue("code2");
        if (c1 instanceof String) { s = c1; }
        if (c2 instanceof String) { s = s + c2; }
        var p = new Profile(s);
        profile = p.valid ? p : null;
        var a = Application.Properties.getValue("aheadKm");
        if (a instanceof Float || a instanceof Number) {
            var km = a.toFloat();
            if (km >= 0.5 && km <= 10.0) { aheadM = km * 1000.0; }
        }
    }

    function compute(info as Activity.Info) as Void {
        along = null;
        var p = profile;
        if (p == null) { return; }
        var dtd = info.distanceToDestination;
        if (dtd != null && dtd > 0 && dtd <= p.total + 1000) {
            along = (p.total - dtd).toFloat();      // navigating the course
        } else if (info.elapsedDistance != null) {
            along = info.elapsedDistance as Float;  // no course: distance ridden
        }
        if (along != null && (along as Float) < 0.0) { along = 0.0; }
    }

    function onUpdate(dc as Graphics.Dc) as Void {
        var bg = getBackgroundColor();
        var fg = bg == Graphics.COLOR_BLACK ? Graphics.COLOR_WHITE : Graphics.COLOR_BLACK;
        dc.setColor(fg, bg);
        dc.clear();
        var w = dc.getWidth();
        var h = dc.getHeight();

        var p = profile;
        if (p == null) { message(dc, fg, bg, "dirtType", "Add a terrain code"); return; }
        if (along == null) { message(dc, fg, bg, "dirtType", "Start the ride"); return; }
        var a = along as Float;
        if (a >= p.total) { message(dc, fg, bg, "dirtType", "End of route"); return; }

        var i = p.indexAt(a);
        var lvl = p.levels[i];
        var ice = p.icy[i];

        // The next change within the look-ahead distance (skip stretches under 30 m ahead of you)
        var next = -1;
        for (var j = i + 1; j < p.ends.size(); j++) {
            if (p.startOf(j) - a > aheadM) { break; }
            if (p.levels[j] != lvl || p.icy[j] != ice) { next = j; break; }
        }

        var small = h < 70;
        var bigFont = small ? Graphics.FONT_SMALL : (h > 140 ? Graphics.FONT_LARGE : Graphics.FONT_MEDIUM);
        var lineFont = small ? Graphics.FONT_XTINY : Graphics.FONT_SMALL;
        var bigH = dc.getFontHeight(bigFont);
        var lineH = dc.getFontHeight(lineFont);
        var stripH = small ? 6 : (h > 140 ? 18 : 12);

        // Line 1: the ground here
        var chip = bigH / 2;
        var y1 = small ? 2 : 4;
        dc.setColor(COLORS[lvl], bg);
        dc.fillRectangle(6, y1 + (bigH - chip) / 2, chip, chip);
        dc.setColor(fg, Graphics.COLOR_TRANSPARENT);
        var here = (w < 120 ? SHORT[lvl] : NAMES[lvl]) + (ice ? " ICE" : "");
        dc.drawText(12 + chip, y1, bigFont, here, Graphics.TEXT_JUSTIFY_LEFT);

        // Line 2: what's coming
        var y2 = y1 + bigH;
        var text;
        if (next >= 0) {
            var inM = p.startOf(next) - a;
            var forM = p.ends[next] - p.startOf(next);
            var name = (w < 160 ? SHORT[p.levels[next]] : NAMES[p.levels[next]]) + (p.icy[next] ? "+ICE" : "");
            text = name + " in " + dist(inM) + (w >= 160 ? ", " + dist(forM) + " long" : "");
        } else {
            text = "Same for " + dist(aheadM < p.total - a ? aheadM : p.total - a);
        }
        if (y2 + lineH <= h - stripH - 2) {
            if (next >= 0 && p.icy[next]) { dc.setColor(ICE_COLOR, Graphics.COLOR_TRANSPARENT); }
            dc.drawText(6, y2, lineFont, text, Graphics.TEXT_JUSTIFY_LEFT);
        }

        // Strip: the next aheadM metres, coloured by terrain, ice striped
        var sy = h - stripH - 2;
        var x0 = 6;
        var sw = w - 12;
        for (var j = i; j < p.ends.size(); j++) {
            var d0 = p.startOf(j) - a;
            if (d0 > aheadM) { break; }
            var d1 = p.ends[j] - a;
            if (d0 < 0) { d0 = 0; }
            if (d1 > aheadM) { d1 = aheadM; }
            var xa = x0 + (sw * d0 / aheadM).toNumber();
            var xb = x0 + (sw * d1 / aheadM).toNumber();
            if (xb <= xa) { xb = xa + 1; }
            dc.setColor(COLORS[p.levels[j]], bg);
            dc.fillRectangle(xa, sy, xb - xa, stripH);
            if (p.icy[j]) {
                dc.setColor(ICE_COLOR, bg);
                for (var x = xa; x < xb; x += 6) { dc.fillRectangle(x, sy, 2, stripH); }
            }
        }
        // Past the end of the route: leave blank; mark "you are here" at the left edge
        dc.setColor(fg, Graphics.COLOR_TRANSPARENT);
        dc.fillRectangle(x0, sy - 2, 2, stripH + 4);
    }

    private function message(dc as Graphics.Dc, fg as Number, bg as Number, title as String, msg as String) as Void {
        var h = dc.getHeight();
        dc.setColor(fg, Graphics.COLOR_TRANSPARENT);
        var f = h < 70 ? Graphics.FONT_XTINY : Graphics.FONT_SMALL;
        var fh = dc.getFontHeight(f);
        dc.drawText(dc.getWidth() / 2, h / 2 - fh, f, title, Graphics.TEXT_JUSTIFY_CENTER);
        dc.drawText(dc.getWidth() / 2, h / 2, f, msg, Graphics.TEXT_JUSTIFY_CENTER);
    }

    // "400 m", "1.2 km", or "0.3 mi" / "800 ft" on a device set to miles
    private function dist(m as Numeric) as String {
        var mf = m.toFloat();
        if (System.getDeviceSettings().distanceUnits == System.UNIT_STATUTE) {
            var mi = mf / 1609.344;
            if (mi < 0.1) { return ((mf * 3.28084 / 50.0).toNumber() * 50).toString() + " ft"; }
            return mi.format("%.1f") + " mi";
        }
        if (mf < 1000.0) { return ((mf / 10.0).toNumber() * 10).toString() + " m"; }
        return (mf / 1000.0).format("%.1f") + " km";
    }
}
