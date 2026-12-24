<div align="center">

# 🚌 Shuttle Service Portal (`SWC-BUS`) — IISER Thiruvananthapuram

Shuttle bus booking portal for the **Student Welfare Council (SWC), IISER Thiruvananthapuram** — weekend night shuttle (**Thampanoor Bus Stand → IISER TVM, 9:00 PM IST, ₹100**) and special / event / round-trip shuttles.

[![Live Portal](https://img.shields.io/badge/Live_Portal-GitHub_Pages-00a6a6?style=for-the-badge&logo=githubpages&logoColor=white)](https://swc-iisertvm.github.io/SWC-BUS/)
[![License: GPL v3](https://img.shields.io/badge/License-GPLv3-1a1a1a?style=for-the-badge&logo=gnu&logoColor=white)](LICENSE)
[![Fonts: SIL OFL 1.1](https://img.shields.io/badge/Fonts-SIL_OFL_1.1-ff3d7f?style=for-the-badge)](https://fonts.google.com/)

### Tech Stack

![HTML5](https://img.shields.io/badge/HTML5-E34F26?style=for-the-badge&logo=html5&logoColor=white)
![CSS3](https://img.shields.io/badge/CSS3-1572B6?style=for-the-badge&logo=css3&logoColor=white)
![JavaScript](https://img.shields.io/badge/JavaScript-ES6+-F7DF1E?style=for-the-badge&logo=javascript&logoColor=1a1a1a)
![Google Sign-In](https://img.shields.io/badge/Google_Identity_Services-OAuth2-4285F4?style=for-the-badge&logo=google&logoColor=white)
![Google Apps Script](https://img.shields.io/badge/Google_Apps_Script-Backend_API-4285F4?style=for-the-badge&logo=google&logoColor=white)
![Google Sheets](https://img.shields.io/badge/Google_Sheets-Database-34A853?style=for-the-badge&logo=googlesheets&logoColor=white)
![Gmail](https://img.shields.io/badge/GmailApp-Notifications-EA4335?style=for-the-badge&logo=gmail&logoColor=white)

</div>

---

## Architecture Overview

```mermaid
flowchart LR
    U["Student / Admin (@iisertvm.ac.in)\nor External Guest (Special Buses)"] --> FE["Static Frontend\n(HTML5 · CSS3 · Vanilla JS\non GitHub Pages)"]
    U --> GIS["Google Identity Services\n(OAuth2 ID Token)"]
    GIS -->|Signed idToken| FE
    FE -->|GET / POST JSON| GAS["Google Apps Script\n(Code.gs · LockService)"]
    GAS -->|Verify Token & Domain Rules| OAUTH["Google tokeninfo\n(Weekend: IISER only · Special: Configurable)"]
    GAS --> GS["Google Sheets\n(Bookings · ServiceControl · SpecialServices ·\nPrivilegedAccounts · AdminAuditLog ·\nTrip-* · TripManifests)"]
    GAS --> MAIL["GmailApp\n(Boarding Passes · Waitlist · Reschedules ·\nCancellations · Close-of-Booking Manifests)"]
```

### Data & Request Flow
1. **Authentication:** Users sign in with Google Identity Services (`idToken`); `Code.gs` verifies every write and private read against `oauth2.googleapis.com/tokeninfo` (never trusting client-supplied emails).
2. **Concurrency & Seat Safety:** Booking, cancellation, waitlist promotion, fleet conflict validation, and rescheduling execute inside `LockService.getScriptLock()` to prevent double-booking.
3. **Automation:** A 5-minute Apps Script trigger (`runMaintenance`) creates upcoming `ServiceControl` weekend rows, archives closed trips into `TripManifests` + emails SWC, and cleans up expired day-of-trip `Trip-*` tabs.

---

## Features

- **Google Sign-In & Role-Based Domain Access:**
  - **Weekend Night Buses:** Strictly restricted to verified `@iisertvm.ac.in` accounts.
  - **Special / Event Buses:** Supports `@iisertvm.ac.in` accounts and (when enabled) external Google / Gmail guests with required visitor details (**Association / School / Org**, **Campus Visit Purpose**, **Contact Phone**, and optional **Reg / ID No**) plus configurable per-bus **External Participant Quota Limits**.
- **5-Bus Fleet (`V1`–`V5`) & Conflict Prevention:**
  - Assignable fleet vehicles (`V1`, `V2`, `V3`, `V4`, `V5`), with Weekend Shuttles defaulting to **`V4`**.
  - Server-side 3-hour departure conflict detection prevents assigning the same bus to overlapping Weekend or Special trips (including Round-Trip outbound vs return legs).
- **Weekend, Special, Round-Trip & Rescheduled Shuttles:**
  - Live availability tracker and countdown for upcoming weekend shuttles (default **9:00 PM IST**, **32 seats**, **₹100**, configurable opening/closing windows).
  - Admin-created special, exam, and **round-trip** shuttles with custom routes, timings, fares (`FREE` or `₹`), purposes, and payment/boarding notes.
  - **Bus Rescheduling:** Move Weekend or Special buses (including paired Round-Trip return legs) to new dates/times/vehicles while preserving existing Booking IDs, seat numbers, and waitlist order, syncing `Bookings` & `Trip-*`, and emailing booked/waitlisted passengers.
  - **Public Visibility Rules:** Disabled or rescheduled Weekend Shuttles stay visible on the portal (`OFF` / `RESCHEDULED` + reason), while disabled Special Buses are hidden from the public portal.
- **Terms & Conditions Enforcement:**
  - Clickable **Terms & Conditions — Shuttle Service Portal** modal (`#termsModal`) accessible from the booking form and portal footer, with mandatory checkbox and server-side consent verification before any booking succeeds.
- **Sequential Boarding-Pass IDs & Standardized Receipts:**
  - Chronological per-service Booking IDs (`W261219-SAT-001`, `S261222-AIR-001`, `-OUT`/`-RET` for round trips) and Group PNRs (`PNR-W261219-01`).
  - Standardized printable Boarding Pass receipts (`Print / Save PDF`, `Copy Slip`) on the portal and in HTML emails.
- **Capacity, Waitlist & Auto-Promotion:**
  - Real-time seat count (first-come, first-served) with FIFO waitlist when full; self-service cancellations automatically promote waitlist `#1` and send confirmation emails.
- **Organized Master Admin Control:**
  - **Live Feed Tab:** Real-time booking stream with 15-second auto-refresh, bus/status filtering, and external visitor details.
  - **Manage Buses Tab (3 Sub-Tabs):**
    - **Weekend Shuttles:** Manage upcoming/rescheduled weekend buses (`Manifest`, `Reschedule`, `Edit / Window`, `Disable`).
    - **Special / Event Buses:** Create/edit special & round-trip buses with grouped fields, `V1–V5` assignment, external guest caps, and paired return-leg rescheduling.
    - **Weekend Defaults:** Configure global default weekend opening/closing windows, departure time, seats, and fare.
  - **Group Bookings Tab:** Bulk Seat (`N`) reservations with shared contacts, WhatsApp/Sheets roster paste parsing, in-place roster editing, and primary-contact group management.
  - **Accounts Tab:** Manage `MASTER_ADMIN` and `PRIVILEGED` accounts with server-enforced per-booking / per-bus limits and `AdminAuditLog` tracking.
- **Automated Close-of-Booking Manifests:**
  - Automatically archives finalized rosters to the permanent **`TripManifests`** sheet and emails the Final Passenger Manifest to `studentwelfare@iisertvm.ac.in` when booking closes, while maintaining day-of-trip `Trip-*` manifest tabs.

---

## Tech Stack Details

| Layer | Technology |
|---|---|
| **Frontend** | Static HTML5, CSS3 (Truck Art UI theme), Vanilla JavaScript (`index.html`, `styles.css`, `app.js`, `config.js`) — zero build tools or npm dependencies |
| **Hosting** | GitHub Pages ([swc-iisertvm.github.io/SWC-BUS](https://swc-iisertvm.github.io/SWC-BUS/)) |
| **Authentication** | Google Identity Services (`accounts.google.com/gsi/client`) + server-side `oauth2.googleapis.com/tokeninfo` verification |
| **Backend** | Google Apps Script Web App (`Code.gs`, kept private via `.gitignore`) |
| **Database** | Google Sheets (`Bookings`, `ServiceControl`, `SpecialServices`, `PrivilegedAccounts`, `AdminAuditLog`, `TripManifests`, and live `Trip-*` tabs) |
| **Concurrency & Config** | Apps Script `LockService`, `PropertiesService`, `CacheService`, and 5-minute time-driven triggers |
| **Email & Assets** | `GmailApp`, `DriveApp` (optional embedded mail logo), and Google Fonts (`Bowlby One`, `Rubik`, `JetBrains Mono`) |

---

## Repository Structure

```text
SWC-BUS/
├── index.html      # Single-page booking portal, Boarding Pass/Manifest/Roster/Reschedule/Terms modals & Admin Control
├── styles.css      # Truck Art responsive UI theme + print-ready Boarding Pass styles
├── app.js          # Client state, Google Sign-In, live countdowns, admin sub-tabs/live-feed & receipts
├── config.js       # Frontend configuration (APPS_SCRIPT_URL, GOOGLE_CLIENT_ID, defaults)
├── SWCBUS.png      # App icon / masthead logo
├── SWC.png         # SWC emblem
├── SWCBUS-mail.png # Email header logo
├── LICENSE         # GNU General Public License v3.0 (GPL-3.0)
├── .gitignore      # Excludes private backend (Code.gs, SETUP.MD)
└── README.md       # Project documentation
```

*(Note: `Code.gs` is intentionally excluded from Git via `.gitignore` and deployed privately inside Google Apps Script.)*

---

## Local Development

Run any static HTTP server from the repository root (matching an authorized JavaScript origin in your Google OAuth Client ID, such as `http://localhost:8000`):

```bash
python3 -m http.server 8000
```

Then open `http://localhost:8000` in your browser.

---

## Licenses & Attributions

- **Project Code:** Licensed under the **GNU General Public License v3.0 (GPL-3.0)** — see [LICENSE](LICENSE).
- **Third-Party Fonts:**
  - **Bowlby One**, **Rubik**, and **JetBrains Mono** (loaded via Google Fonts) — licensed under the **SIL Open Font License, Version 1.1 (OFL-1.1)**.
- **Third-Party Services & SDKs:**
  - **Google Identity Services**, **Google Apps Script**, **Google Sheets**, and **GmailApp** — governed by Google APIs / Google Workspace Terms of Service.

---

## Contributors & Credits

- **[ESV43](https://github.com/ESV43)** — Original creator, Google Sheets + Apps Script backend architecture, trip-sheet automation, and email slip foundations.
- **[tshrayansh](https://github.com/SWC-IISERTVM/SWC-BUS/commits?author=tshrayansh)** — Master Admin web portal (organized `Manage Buses` sub-tabs, `Live Feed`, `Group Bookings`, `Accounts`), 5-bus fleet (`V1`–`V5`) assignment & conflict prevention, bus & round-trip rescheduling, external guest Special Bus support & quota limits, sequential Boarding-Pass IDs & printable receipts, automated `TripManifests` archival, Terms & Conditions enforcement, and Truck Art UI theme implementation.
- **Student Welfare Council (SWC), IISER Thiruvananthapuram** — Operations, coordination, and shuttle service management.
