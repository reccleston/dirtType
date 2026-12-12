import Toybox.Lang;

// The terrain along a route, read from the code dirtType's web app makes (js/bikeexport.js, garminCode).
// Format (bike/FORMAT.md): "DT1" + route length (4 base-36 digits, 10 m units) + one 3-character group per
// stretch: state ("0"-"5" = Firm, Tacky, Soft, Muddy, Sloppy, Road; "G"-"L" = the same with ice) and
// length (2 base-36 digits, 50 m units). Spaces, line breaks and letter case don't matter.
class Profile {
    var total as Number = 0;              // route length (m)
    var ends as Array<Number> = [];       // where each stretch ends (m from the start)
    var levels as Array<Number> = [];     // 0..5 (Firm..Road)
    var icy as Array<Boolean> = [];
    var valid as Boolean = false;

    function initialize(code as String) {
        parse(code);
    }

    // Value of one base-36 digit, or -1
    private function digit(c as Char) as Number {
        var n = c.toNumber();
        if (n >= 48 && n <= 57) { return n - 48; }   // 0-9
        if (n >= 65 && n <= 90) { return n - 55; }   // A-Z
        if (n >= 97 && n <= 122) { return n - 87; }  // a-z
        return -1;
    }

    private function parse(code as String) as Void {
        var raw = code.toCharArray();
        var d = [] as Array<Number>;
        for (var i = 0; i < raw.size(); i++) {
            var v = digit(raw[i]);
            if (v >= 0) { d.add(v); }
        }
        // "DT1": D=13, T=29, 1=1
        if (d.size() < 10 || d[0] != 13 || d[1] != 29 || d[2] != 1) { return; }
        total = (((d[3] * 36 + d[4]) * 36 + d[5]) * 36 + d[6]) * 10;
        var at = 0;
        for (var k = 7; k + 2 < d.size(); k += 3) {
            var s = d[k];
            var ice = false;
            if (s >= 16 && s <= 21) { s = s - 16; ice = true; }   // G..L
            else if (s > 5) { return; }                           // not a state: bad code
            var len = (d[k + 1] * 36 + d[k + 2]) * 50;
            if (len <= 0) { return; }
            at += len;
            ends.add(at);
            levels.add(s);
            icy.add(ice);
        }
        valid = ends.size() > 0 && total > 0;
    }

    // Index of the stretch at distance m (the last one past the end)
    function indexAt(m as Float) as Number {
        var n = ends.size();
        for (var i = 0; i < n; i++) {
            if (m < ends[i]) { return i; }
        }
        return n - 1;
    }

    function startOf(i as Number) as Number {
        return i == 0 ? 0 : ends[i - 1];
    }
}
