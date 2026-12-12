import Toybox.Application;
import Toybox.Lang;
import Toybox.WatchUi;

// dirtType data field: shows the terrain here and what's coming up, from a route analyzed in the dirtType web app.
class DirtTypeApp extends Application.AppBase {
    var field as DirtTypeField or Null = null;

    function initialize() {
        AppBase.initialize();
    }

    function getInitialView() {
        field = new DirtTypeField();
        return [ field ];
    }

    // A new code pasted in Garmin Connect (phone) or Garmin Express arrives here
    function onSettingsChanged() as Void {
        if (field != null) {
            (field as DirtTypeField).loadSettings();
        }
        WatchUi.requestUpdate();
    }
}
