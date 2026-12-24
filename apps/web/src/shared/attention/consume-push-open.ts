import { consumePushOpenMarker } from './push-open-marker.js';

/** Side-effect вход для `main.tsx`: снимает `nodus_push_open=1` из URL до импорта роутера (#1837). */
consumePushOpenMarker();
