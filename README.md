# Ride Buzz (test app)

Checks two things before the full route app gets built: can a locked iPhone in a pocket buzz left and right, and does GPS keep recording?

## Planner

The **Plan** tab is a cartoon map with road names, loops from home, sketch to route, tap-to-add places and saved routes. Turn-by-turn buzzing is not built yet.

1. Make a free key at https://openrouteservice.org and paste it into the app's settings. It stays on the phone: never add it to this repository.
2. Set home in settings (postcode search, or tap the map). Also stays on the phone.

Map data: OpenStreetMap contributors, tiles by OpenFreeMap. Routing: openrouteservice.

## Get the app file
GitHub > Actions > latest "Build iPhone app" run > Artifacts > RideBuzz. Unzip it to get `RideBuzz.ipa`.

## Install from Windows
1. Install Sideloadly from sideloadly.io, plus the versions of iTunes and iCloud it asks for.
2. Plug in the iPhone, tap Trust, drag in `RideBuzz.ipa`, enter an Apple ID and press Start. Sideloadly is not made by Apple, so a spare Apple ID is safer.
3. iPhone: Settings > General > VPN & Device Management > trust your Apple ID.
4. iPhone: Settings > Privacy & Security > Developer Mode > on, then restart.

With a free Apple ID it stops opening after 7 days. Install it again over the top to refresh it.

## Before testing
- Settings > Sounds & Haptics: haptics should play in silent mode.
- Settings > Accessibility > Touch > Vibration: on.

## Test
1. At home, try Left with methods A, B and C, locking the phone each time. Use the first one that buzzes.
2. On a ride, run Mystery ride and remember the buzzes in order. Stop somewhere safe, then reveal the answers.
3. Press Stop and save. A longest gap of a few seconds is good; minutes means recording broke.

Rides stay on the phone unless you share them. Never add a GPX file to this repository: it shows where you live.
