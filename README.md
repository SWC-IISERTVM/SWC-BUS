<div align="center">

# 🚌 SWC Bus Slip — IISER Thiruvananthapuram

Shuttle bus booking portal for the **Student Welfare Council (SWC), IISER Thiruvananthapuram** — weekend night bus (**Thampanoor Bus Stand → IISER TVM, 9:00 PM IST**) and special event shuttles.

[![Live Portal](https://img.shields.io/badge/Live_Portal-GitHub_Pages-12784a?style=for-the-badge&logo=githubpages&logoColor=white)](https://swc-iisertvm.github.io/SWC-BUS/)
[![License: GPL v3](https://img.shields.io/badge/License-GPLv3-191712?style=for-the-badge&logo=gnu&logoColor=white)](LICENSE)
[![Fonts: SIL OFL 1.1](https://img.shields.io/badge/Fonts-SIL_OFL_1.1-6d675c?style=for-the-badge)](https://fonts.google.com/)

### Tech Stack

![HTML5](https://img.shields.io/badge/HTML5-E34F26?style=for-the-badge&logo=html5&logoColor=white)
![CSS3](https://img.shields.io/badge/CSS3-1572B6?style=for-the-badge&logo=css3&logoColor=white)
![JavaScript](https://img.shields.io/badge/JavaScript-ES6+-F7DF1E?style=for-the-badge&logo=javascript&logoColor=191712)
![Google Sign-In](https://img.shields.io/badge/Google_Identity_Services-@iisertvm.ac.in-4285F4?style=for-the-badge&logo=google&logoColor=white)
![Google Apps Script](https://img.shields.io/badge/Google_Apps_Script-Backend_API-4285F4?style=for-the-badge&logo=google&logoColor=white)
![Google Sheets](https://img.shields.io/badge/Google_Sheets-Database-34A853?style=for-the-badge&logo=googlesheets&logoColor=white)
![Gmail](https://img.shields.io/badge/GmailApp-Notifications-EA4335?style=for-the-badge&logo=gmail&logoColor=white)

</div>

---

## Architecture Overview

```mermaid
flowchart LR
    U["Student / Coordinator / Admin\n(@iisertvm.ac.in)"] --> FE["Static Frontend\n(HTML5 · CSS3 · Vanilla JS\non GitHub Pages)"]
    U --> GIS["Google Identity Services\n(OAuth2 ID Token)"]
    GIS -->|Signed idToken| FE
    FE -->|GET / POST JSON| GAS["Google Apps Script\n(Code.gs · LockService)"]
    GAS -->|Verify Token| OAUTH["Google tokeninfo\n(@iisertvm.ac.in check)"]
    GAS --> GS["Google Sheets\n(Bookings · ServiceControl ·\nSpecialServices · PrivilegedAccounts ·\nAdminAuditLog · Trip-*)"]
    GAS --> MAIL["GmailApp\n(Confirmations · Waitlist ·\nCancellations · Group Slips)"]
```

---

## Features

- **Institutional Google Sign-In:** Restricted strictly to verified `@iisertvm.ac.in` accounts (validated both client-side and server-side via Google ID tokens).
- **Weekend & Special Shuttles:**
  - Auto-computed Saturday & Sunday 9:00 PM buses (same-day booking window: **5:30 PM – 9:00 PM IST**, overridable via `ServiceControl`).
  - Admin-configured event/extra buses via `SpecialServices`.
- **Capacity, Waitlist & Auto-Promotion:**
  - Real-time seat count (default 32 seats, first-come first-served) with FIFO waitlist when full.
  - Self-service cancellation automatically promotes waitlist `#1` and sends confirmation emails.
- **Privileged Booking Accounts & Master Admin Controls:**
  - **Master Admins** (configured server-side in Apps Script) can pre-book before opening windows, manage privileged account permissions & per-booking/per-bus ticket limits, perform **Bulk Seat (`N`)** reservations with shared contacts + smart WhatsApp/Sheets roster paste, edit rosters in place, copy WhatsApp-formatted slips, and view/cancel group bookings.
  - **Privileged Accounts** authorized by Master Admins can book multiple tickets on behalf of other passengers within their configured limits.
  - **Group Contacts** listed on bulk bookings receive email confirmations and can view or cancel their own group booking via **My bookings**.
- **Automated Manifests & Email Notifications:**
  - Auto-generated `Trip-YYYY-MM-DD` / `Trip-<serviceId>` confirmed-passenger sheets (cleaned up 4 hours after departure).
  - Automated paper-slip HTML email confirmations, waitlist alerts, promotions, and cancellations with portal links.

---

## Tech Stack Details

| Layer | Technology |
|---|---|
| **Frontend** | Static HTML5, CSS3, Vanilla JavaScript (`index.html`, `styles.css`, `app.js`, `config.js`) — zero build tools or npm dependencies |
| **Hosting** | GitHub Pages |
| **Authentication** | Google Identity Services (`accounts.google.com/gsi/client`) + server-side `oauth2.googleapis.com/tokeninfo` verification |
| **Backend** | Google Apps Script Web App (`Code.gs`, kept private via `.gitignore`) |
| **Database** | Google Sheets (`Bookings`, `ServiceControl`, `SpecialServices`, `PrivilegedAccounts`, `AdminAuditLog`, and auto-managed `Trip-*` manifest tabs) |
| **Concurrency & Config** | Apps Script `LockService`, `PropertiesService`, `CacheService`, and time-driven triggers |
| **Email & Assets** | `GmailApp`, `DriveApp` (optional embedded mail logo), and Google Fonts (`Archivo`, `Space Mono`) |

---

## Repository Structure

```text
SWC-BUS/
├── index.html      # Single-page bus slip UI, booking form, My bookings & hidden Admin UI
├── styles.css      # Paper-slip responsive styling
├── app.js          # Client state, Google Sign-In, booking/admin interactions
├── config.js       # Frontend configuration (APPS_SCRIPT_URL, GOOGLE_CLIENT_ID, route defaults)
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
  - **Archivo** & **Space Mono** (loaded via Google Fonts) — licensed under the **SIL Open Font License, Version 1.1 (OFL-1.1)**.
- **Third-Party Services & SDKs:**
  - **Google Identity Services**, **Google Apps Script**, **Google Sheets**, and **GmailApp** — governed by Google APIs / Google Workspace Terms of Service.

---

## Contributors & Credits

- **[ESV43](https://github.com/ESV43)** — Original creator, frontend slip design, Google Sheets + Apps Script backend architecture, trip-sheet automation, and email slip templates.
- **[tshrayansh](https://github.com/SWC-IISERTVM/SWC-BUS/commits?author=tshrayansh)** — Privileged booking accounts, Master Admin controls, admin bulk roster & pre-booking workflows, primary-contact group management, and security/UI hardening.
- **Student Welfare Council (SWC), IISER Thiruvananthapuram** — Operations, coordination, and shuttle service management.
