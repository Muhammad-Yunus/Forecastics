<div align="center">

<img src="./docs/icon.svg" alt="Forecastics Icon" width="76" height="76" />

# Forecastics

**Real-Time Signal Forecasting, DSP Pipeline Studio & ESP32 Edge-ML Platform**

[![React 19](https://img.shields.io/badge/React-19-15803D?style=flat-square&logo=react&logoColor=white)](https://react.dev/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.x%2B-15803D?style=flat-square&logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Express](https://img.shields.io/badge/Backend-Express_4_%2B_WebSocket-16A34A?style=flat-square&logo=express&logoColor=white)](https://expressjs.com/)
[![PostgreSQL](https://img.shields.io/badge/PostgreSQL_16-Drizzle_ORM-15803D?style=flat-square&logo=postgresql&logoColor=white)](https://orm.drizzle.team/)
[![RustFS S3](https://img.shields.io/badge/Storage-RustFS_S3-16A34A?style=flat-square&logo=amazons3&logoColor=white)](https://rustfs.com/)
[![ESP32 Edge](https://img.shields.io/badge/Edge_Target-ESP32_%2F_ESP32--S3-15803D?style=flat-square&logo=espressif&logoColor=white)](https://www.espressif.com/)
[![Fluent UI](https://img.shields.io/badge/Design-Fluent_UI_9_%2B_Tailwind_v4-16A34A?style=flat-square)](https://react.fluentui.dev/)

</div>

---

**Forecastics** is a full-stack visual signal-processing, time-series forecasting, and embedded edge-ML engineering studio. Assemble directed acyclic graphs (DAGs) from **64 mathematical DSP, statistical, forecasting, and anomaly detection blocks**, connect real industrial and environmental streams (**MQTT**, **Modbus RTU/TCP**, **HTTP Webhooks/Pollers**, **Web Serial UART**, and **CSV datasets**), monitor calibrated residuals in real time, and compile self-contained **C/C++ ESP32 / ESP32-S3 firmware** (`INT8`, `FP16`, or `FP32` with optional ESP-DSP vector acceleration).

All state—pipeline DAGs, AES-256-GCM encrypted credentials, SHA-256 hashed API Bearer tokens, trained weight snapshots, telemetry metrics, and request trace logs—persists exclusively on the server with **zero browser storage** (`localStorage` / `sessionStorage` / `IndexedDB`).

---

## Application Screenshots

### 1. Projects Dashboard (`Forecastics / Projects`)
Displays live project counts, deployment status KPIs, category filters, and inline historical + forecast confidence sparklines across all configured pipelines.

![Forecastics Projects Dashboard](./docs/projects-dashboard.png)

### 2. Visual Pipeline Canvas (`64 DSP & ML Blocks`)
Interactive React Flow DAG studio with topological cycle-checked execution, node-level sparklines, right-hand live forecast + 95% confidence interval charts, residual error histograms, anomaly telemetry, and a real-time command terminal.

![Forecastics Pipeline Canvas](./docs/pipeline-canvas.png)

### 3. Data Sources & Encrypted Credentials
Manage MQTT/MQTTS brokers, Modbus TCP/RTU registers, live HTTP JSON pollers & inbound webhooks, browser Web Serial UART hardware streams, and RustFS-backed CSV datasets with AES-256-GCM credential encryption and live connection latency probing.

![Forecastics Data Sources](./docs/data-sources.png)

### 4. API Service & Edge Firmware Deployment (`ESP32 / ESP32-S3`)
Expose any calibrated pipeline as a SHA-256 Bearer-authenticated REST endpoint or MQTT worker, inspect real-time JSON inference payloads, or compile and export downloadable `.zip` C/C++ firmware libraries (`foresense_model.h`, `foresense_inference.cpp`, `platformio.ini`, `CMakeLists.txt`, `weights.bin`) and flash manifests over Web Serial.

![Forecastics Deployment & Edge Firmware](./docs/deployment-edge.png)

### 5. Real-Time Telemetry & Residual Logging
Track live ingestion throughput (`msg/s`), p50/p95/p99 inference latency, MAE/RMSE/MAPE residual error distributions, and filterable WebSocket-streamed inference logs.

![Forecastics Telemetry & Logging](./docs/telemetry-logging.png)

### 6. Structured System Traces & Diagnostics
Correlated `X-Request-Id` trace telemetry across API routes, DAG engine, connectors, firmware compiler, storage, and database probes with runtime memory health and JSON diagnostic bundle export.

![Forecastics System Traces & Diagnostics](./docs/system-traces.png)

### 7. Infrastructure & Runtime Diagnostics
Live verification of PostgreSQL / Drizzle ORM connectivity, RustFS S3 artifact bucket status, AES-256-GCM encryption posture, WebSocket client counts, and process trace counters.

![Forecastics Settings & Infrastructure Diagnostics](./docs/settings-diagnostics.png)

---

## Project Structure

```text
forecastics/
├── docs/                                # Application screenshots & documentation assets
│   ├── icon.svg
│   ├── projects-dashboard.png
│   ├── pipeline-canvas.png
│   ├── data-sources.png
│   ├── deployment-edge.png
│   ├── telemetry-logging.png
│   ├── system-traces.png
│   └── settings-diagnostics.png
├── server/                              # Backend services, engine, connectors & compiler
│   ├── bootstrap/
│   │   └── catalogProvisioner.ts        # Provisions 20 domain pipelines & 8 live/hardware connectors
│   ├── connectors/
│   │   └── connectorManager.ts          # Real MQTT/MQTTS, Modbus TCP, HTTP poller, SSRF guard & CSV parsers
│   ├── db/
│   │   ├── index.ts                     # PostgreSQL pool (PGHOST/PGPORT/PGUSER/PGPASSWORD/PGDATABASE)
│   │   ├── repository.ts                # Drizzle PostgreSQL persistence + embedded server fallback store
│   │   └── schema.ts                    # Drizzle ORM tables (projects, pipelines, sources, models, deployments, logs)
│   ├── engine/
│   │   └── forecastEngine.ts            # 64-block topological DAG DSP/ML engine, Ridge AR, SARIMAX, Holt-Winters, anomalies
│   ├── firmware/
│   │   └── esp32Generator.ts            # Self-contained C/C++ ESP32/ESP32-S3 firmware & manifest .zip compiler
│   ├── storage/
│   │   └── rustfs.ts                    # RustFS S3 object storage client (@aws-sdk/client-s3)
│   └── utils/
│       ├── crypto.ts                    # AES-256-GCM credential cipher & SHA-256 API token hashing
│       └── tracer.ts                    # Ring-buffered & JSONL-persisted structured request/subsystem tracer
├── src/                                 # React 19 + Fluent UI frontend SPA
│   ├── components/
│   │   ├── AppShell.tsx                 # Global navigation rail & breadcrumb header
│   │   ├── ProjectsView.tsx             # KPI overview, category filtering, import/export & project cards
│   │   ├── PipelineCanvasView.tsx       # 3-column React Flow DAG editor, live charts & CLI log drawer
│   │   ├── SignalFlowNode.tsx           # Custom flow node with inline sparkline, CI band & anomaly markers
│   │   ├── DataSourcesView.tsx          # Connector cards, CSV RustFS upload, Web Serial & credential inspector
│   │   ├── DeploymentView.tsx           # REST/MQTT deployment controls, test console & ESP32 compiler UI
│   │   ├── TelemetryView.tsx            # Throughput/latency/residual charts, logs & System Traces inspector
│   │   └── SettingsView.tsx             # Infrastructure & runtime health diagnostics
│   ├── data/
│   │   └── nodeCatalog.ts               # Metadata & default parameters for all 64 DSP/ML/Anomaly blocks
│   ├── hooks/
│   │   └── useWebSocket.ts              # Live /ws client for logs, executions & traces
│   ├── lib/
│   │   └── api.ts                       # Typed REST client with traceId error correlation
│   ├── types/
│   │   └── foresense.ts                 # Shared TypeScript interfaces for nodes, models & telemetry
│   ├── App.tsx                          # Custom FluentProvider green brand theme & workspace router
│   ├── index.css                        # Tailwind CSS v4 + React Flow styling
│   └── main.tsx                         # React root mount
├── server.ts                            # Unified Express API, WebSocket hub & Vite dev/prod server
├── docker-compose.yml                   # Local PostgreSQL 16 + RustFS S3 infrastructure stack
├── drizzle.config.ts                    # Drizzle Kit PostgreSQL migration configuration
├── index.html                           # Document metadata & Google Fonts (Plus Jakarta Sans, JetBrains Mono)
├── metadata.json                        # App capability manifest
├── package.json                         # Scripts & dependencies
├── tsconfig.json                        # TypeScript compiler options
└── vite.config.ts                       # Vite + React + Tailwind v4 build config
```

---

## System Architecture

```mermaid
flowchart LR
    subgraph Sources["External Signal & Data Sources"]
        MQTT["MQTT / MQTTS Brokers"]
        MODBUS["Modbus RTU / TCP Devices"]
        HTTP["HTTP JSON APIs & Webhooks"]
        SERIAL["Web Serial UART (921600 baud)"]
        CSV["CSV / Time-Series Uploads"]
    end

    subgraph Backend["Forecastics Backend (Node.js + Express + WS)"]
        CM["Connector Manager\n(SSRF Guard, CSV/JSON/Float32)"]
        DAG["Topological DAG Engine\n(64 DSP / ML / Drift Blocks)"]
        AUTH["Crypto & Auth\n(AES-256-GCM, SHA-256 Tokens)"]
        TRACE["Structured Tracer\n(X-Request-Id + JSONL)"]
        FW["ESP32 C++ Compiler\n(INT8 / FP16 / FP32 + ESP-DSP)"]
    end

    subgraph Persistence["Server Persistence Layer"]
        PG[("PostgreSQL 16\n(Drizzle ORM)")]
        S3[("RustFS S3\n(Datasets, Weights, Firmware .zip)")]
    end

    subgraph Clients["Studio UI & Edge Consumers"]
        UI["React 19 + Fluent UI Studio\n(React Flow Canvas + Recharts)"]
        API["REST Clients\nPOST /api/v1/predict/:slug"]
        MCU["ESP32 / ESP32-S3\n(PlatformIO / ESP-IDF / Arduino)"]
    end

    MQTT & MODBUS & HTTP & SERIAL & CSV --> CM
    CM --> DAG
    DAG --> PG
    DAG --> S3
    AUTH --> PG
    TRACE --> UI
    DAG -- "WebSocket (/ws)" --> UI
    UI -- "REST / PUT / POST" --> Backend
    DAG --> API
    FW --> S3
    FW --> MCU
```

### Key Architectural Guarantees
- **Topological Cycle-Safe DAG Execution:** `server/engine/forecastEngine.ts` validates graph reachability via Kahn's algorithm, detects cycles and unconnected sinks, supports multi-stream fusion, and executes 64 real mathematical blocks (FIR/IIR/Butterworth/Chebyshev/Savitzky-Golay/Kalman/Wavelet Haar DSP, Ridge Autoregression, Holt-Winters, SARIMAX, Theta, DeepAR/LSTM/GRU/TCN/PatchTST-style neural surrogates, and MAD/CUSUM/EWMA/Page-Hinkley/IQR anomaly detectors).
- **Zero-Browser-Storage Security:** Credentials are encrypted with AES-256-GCM (`FORESENSE_MASTER_KEY`), external API tokens are stored solely as SHA-256 digests, and outbound HTTP/MQTT connectors block loopback/link-local/metadata SSRF targets (`169.254.169.254`, `127.0.0.1`, etc.).
- **Compilable Microcontroller Output:** `server/firmware/esp32Generator.ts` emits standards-compliant C/C++17 headers (`foresense_model.h`, `foresense_inference.cpp`) using static working buffers to prevent FreeRTOS 8 KB stack overflows, with zero non-existent library imports and optional `esp_dsp.h` vector dot-product hooks for ESP32-S3.

---

## Tech Stack

| Layer | Technology |
| :--- | :--- |
| **Frontend Framework** | React 19, TypeScript, Vite 8 |
| **UI System & Canvas** | Microsoft Fluent UI v9 (`@fluentui/react-components`), Tailwind CSS v4, `@xyflow/react`, Recharts, Lucide Icons |
| **Backend & Realtime** | Node.js 22+, Express 4 (`tsx`), `ws` WebSocket Server, Zod Validation |
| **Relational Database** | PostgreSQL 16 + Drizzle ORM (`drizzle-orm/node-postgres`, `pg`) |
| **Object & Artifact Storage** | RustFS (S3-Compatible Object Storage via `@aws-sdk/client-s3`) |
| **Industrial & IoT Connectors** | `mqtt` (MQTT/MQTTS), `modbus-serial` (Modbus TCP), Browser Web Serial API, HTTP Poller & Webhooks, `multer` CSV Ingest |
| **Edge Firmware Packaging** | `jszip` C/C++17 Generator targeting PlatformIO, Arduino IDE, and ESP-IDF (`ESP32` / `ESP32-S3`) |

---

## How to Build

### 1. Prerequisites
- **Node.js** `>= 20` (tested on Node `v22.24.0`)
- **Docker & Docker Compose** (for PostgreSQL 16 and RustFS S3 storage)

### 2. Install Dependencies & Configure Environment
```bash
npm install
cp .env.example .env
```

Edit `.env` with your PostgreSQL, RustFS, and master encryption settings:
```env
APP_URL=http://localhost:3000

# PostgreSQL Connection (Drizzle ORM)
PGHOST=localhost
PGPORT=5432
PGUSER=foresense
PGPASSWORD=foresense_dev_password
PGDATABASE=foresense

# RustFS S3-Compatible Object Storage
RUSTFS_ENDPOINT=http://localhost:9000
RUSTFS_ACCESS_KEY=foresense_admin
RUSTFS_SECRET_KEY=foresense_secret_key
RUSTFS_BUCKET=foresense-artifacts
RUSTFS_REGION=us-east-1

# AES-256-GCM Master Encryption Key (generate 32 random bytes as hex)
FORESENSE_MASTER_KEY=<64-hex-char-secret>
```

### 3. Start PostgreSQL & RustFS and Push Schema
```bash
docker compose up -d
npx drizzle-kit push
```
> **Note:** When running without external PostgreSQL or RustFS during quick local evaluation, Forecastics automatically falls back to its local encrypted persistence layer and replays seamlessly once external services are configured.

### 4. Type-Check & Build Production Bundle
```bash
# TypeScript type-check
npm run lint

# Build optimized Vite SPA assets into dist/
npm run build
```

---

## How to Deploy

### Option A: Production Node.js + Vite Server
```bash
export NODE_ENV=production
export PORT=3000

npm ci
npm run build
npm run start
```
In production (`NODE_ENV=production`), `server.ts` serves the compiled `dist/` SPA, mounts all `/api/*` REST routes, runs the `/ws` WebSocket telemetry broadcaster, and exposes `GET /api/system/health` for load balancer readiness checks.

### Option B: Containerized Backing Services + App Process
1. Provision **PostgreSQL 16** and **RustFS S3** (or any S3-compatible bucket) via `docker compose up -d` or managed cloud equivalents.
2. Push schema migrations (`npx drizzle-kit push`).
3. Supply `PGHOST`, `PGPORT`, `PGUSER`, `PGPASSWORD`, `PGDATABASE`, `RUSTFS_*`, and a persistent 32-byte hex `FORESENSE_MASTER_KEY` as environment secrets.
4. Start the server on port `3000` (`npm run start`).

### Option C: Flashing Edge Firmware to ESP32 / ESP32-S3
1. Train your pipeline in the **Pipeline Canvas** to calibrate AR weights, seasonal harmonic profiles, and quantization scale factors.
2. Open the **Deployment** view, select **ESP32** or **ESP32-S3**, choose quantization (`INT8`, `FP16`, or `FP32`) and windowing (`Hamming`, `Hann`, `Blackman`, `Rectangular`).
3. Click **Download C++ Library .zip** and flash via:
   - **PlatformIO:** Unzip and run `pio run -t upload`
   - **Arduino IDE:** Import the `.zip` library and open `examples/main/main.ino`
   - **ESP-IDF:** Add the directory as a component (`CMakeLists.txt` included)
   - **Browser Web Serial:** Connect your board over USB and click **Flash via Web Serial** (`921600` baud) in Chromium.
