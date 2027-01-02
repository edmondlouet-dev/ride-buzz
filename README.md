# Squiggle

(Started life as Ride Buzz, so the repository and the app file keep that name.)

A cycling route planner for iPhone that buzzes your turns, so the phone can stay in your pocket.

- **Plan:** loops by distance, hills and scenery, training loops by time, sketch to route, or tap places
- **Meet:** cafes, parks and stations that are a fair ride for two people
- **Ride:** 1 buzz for right, 2 for left, 5 for off route. No buzz means carry on. Works with the phone locked, with a live card on the lock screen
- **Laps:** set a start line mid-ride. Crossing it starts the timer, crossing it again ends the lap (3 buzzes). You race your best lap as you go
- **Roads you ride often:** found by themselves after three goes, then timed against your best
- **Quiet turns:** turns you've taken three times the same way stop buzzing
- **No gravel:** routes with loose ground are asked for again until they go round it
- **Home:** a loop that gets you back by a set time, and one button that routes you home mid-ride
- **Sensors:** Bluetooth heart rate and cadence. One long rumble when you've been over your easy heart rate for 20 seconds
- **Rides:** a diary with a calendar, comparison with the last time, a summary to paste to a coach, and automatic backup to a folder you choose

## Set up

1. Each push builds `RideBuzz.ipa` in the Actions tab. Install it with Sideloadly. With a free Apple ID it runs for 7 days: install it again over the top to refresh it.
2. Get a free key from https://openrouteservice.org and paste it into the app's settings.
3. Set home with a postcode.

Never add a key, a GPX file, a backup or `private.json` to this repository: they show where you live and ride.

## How it fits together

- `Web/` is the interface. `logic.js` is the route maths and `nav.js` decides when to buzz. `ui.js` is how things move.
- `Sources/RideEngine.swift` runs `nav.js` outside the web page, because iOS pauses web pages when the phone is locked.

Map data: OpenStreetMap contributors, via OpenMapTiles and OpenFreeMap. Routing: openrouteservice by HeiGIT. Postcodes: postcodes.io. Wind: Open-Meteo.
