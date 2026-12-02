# ROOT IQ

**Grow Smarter. Save Water. Protect Roots.**

A weather-aware smart irrigation system: soil sensor, ESP32, weather forecast, decision engine, relay-controlled pump and a live web dashboard.

    SOIL SENSOR -> ESP32 -> WEATHER ANALYSIS -> DECISION ENGINE -> WATER PUMP -> LIVE DASHBOARD

## Repository layout
| Folder | Contents |
|---|---|
| `backend/` | Node.js + Express API, PostgreSQL schema, device API, decision engine. `backend/public/index.html` is the dashboard it serves. |
| `firmware/` | ESP32 Arduino sketch (`rootiq_esp32.ino`) with local safety shutoffs. |
| `web/rootiq-demo.html` | Single-file dashboard demo (simulated data, no install needed). |
| `web/root-pump-standalone.html` | Standalone controller page with crop and soil-type thresholds. |
| `docs/` | Related-work summary (PDF). |

## Quick start (demo, no hardware)
Open `web/rootiq-demo.html` in a browser. It runs in clearly labelled DEMO MODE with simulated readings.

## Run the backend
    cd backend
    cp .env.example .env        # set DATABASE_URL and a long JWT_SECRET
    npm install
    npm run db                  # applies schema.sql
    npm start                   # http://localhost:3000

Open http://localhost:3000, go to Devices, create a backend account, then "Generate ESP32 key". Put the key and server address into `firmware/rootiq_esp32.ino`, calibrate `RAW_DRY` / `RAW_WET`, and flash.

## Safety design
Server: invalid-sensor lock, saturation lock, duration cap, auto-stop at target, command debounce and expiry. Firmware: independent run limit, hard 30-minute cap, pump off on invalid sensor, pump off after 2 minutes without server contact.

## Status (honest)
- The dashboard demo uses simulated data.
- Backend and firmware have not yet been tested together on real hardware.
- Weather in the demo is simulated; the backend uses Open-Meteo (no key).
- Water savings shown are estimates unless a flow sensor is added.
- Forgot-password email is not implemented.
- Replace `setInsecure()` in the firmware with a pinned certificate before real use.

## Roadmap
Forecast trust score, soil-type learning, flow-meter measured savings, multi-zone water budget, Kannada/Hindi interface, Telegram two-way control.

## License
MIT
