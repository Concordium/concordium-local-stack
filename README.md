# Concordium P10 Localnet

This repo provides everything you need to run a local Concordium blockchain for development and testing. The setup includes:

* **P10 Node** with GRPC on port 20100
* **Node Collector**
* **Wallet Proxy** on port 7013
* **Node Collector Backend** on port 7014
* **CCDScan Explorer** on port 7016
* **Test Identity Provider** for wallet ID issuance
* **PostgreSQL Database** supporting wallet proxy & CCDScan
* **pgAdmin** on port 8432 for database management
* **Web Server** on port 7020 for PLT token metadata

## Prerequisites

Before starting, you'll need to install the following tools:

### 1. Install Docker Desktop

Download and install Docker Desktop from [docker.com](https://www.docker.com/products/docker-desktop/)

**For Apple Silicon Macs:** After installing Docker Desktop, enable Rosetta emulation:
1. Open Docker Desktop
2. Go to Settings (gear icon)
3. Navigate to **General**
4. Check **"Use Rosetta for x86_64/amd64 emulation on Apple Silicon"**
5. Click **Apply & Restart**

### 2. Install jq

**macOS:**
```bash
brew install jq
```

**Verify installation:**
```bash
jq --version
```

### 3. Download the concordium-client tool

Download the concordium-client tool for your platform from the [developer documentation](https://docs.concordium.com/en/mainnet/docs/installation/downloads.html#concordium-client-client-version).

**Verify installation:**
```bash
concordium-client --version
```

This should display version `9.1.4` or similar.

### 4. Download the genesis-creator tool

Download the genesis-creator tool for your platform from the [developer documentation](https://docs.concordium.com/en/mainnet/docs/installation/downloads.html#genesis-creator-tool-genesis-creator-version).

**Verify installation:**
```bash
genesis-creator --version
```

This should display version `0.8.1` or similar.

#### Upgrading from P9
If you are upgrading from a P9 local stack:
1) Update `concordium-client` to the latest version.
2) Run the shell script `update-to-p10.sh` to perform a protocol update.

(this will be scheduled to be effective 10 minutes after the script runs, and the update will occur after the subsequent epoch)

#### Troubleshooting

**"concordium-client: command not found"**

If you encounter this error, it means your system cannot locate the `concordium-client` binary. Make sure it is in your PATH.

**"genesis-creator: command not found"**

If you encounter this error, it means your system cannot locate the `genesis-creator` binary. Make sure it is in your PATH.

## Setup Instructions

### Step 1: Clone the Repository

```bash
git clone <repository-url>
cd local-p9-stack
```

### Step 2: Initialize the Genesis Block

Run the initialization script to generate the genesis block and configuration files:

```bash
./initialise.sh
```

You should see output indicating successful creation of accounts, bakers, identity providers, and the genesis block.

### Step 3: Start the Localnet

Start all services using Docker Compose:

```bash
docker compose up --detach
```

`CONTAINER_UID` and `CONTAINER_GID` are optional overrides. When they are unset,
the node ownership task and node process default to `10001:10001`, the identity
baked into the node image, while pgAdmin defaults to `5050:0`, the identity baked
into its image. To run them all as the same local user instead, set both, for
example:

```bash
CONTAINER_UID="$(id -u)" CONTAINER_GID="$(id -g)" docker compose up --detach
```

`RESTART_POLICY` is also optional and defaults to `unless-stopped`, so every
long-running container comes back when Docker restarts unless it was explicitly
stopped. The one-shot `node-ownership` setup task is intentionally excluded. To
use a different Docker restart policy, set it when starting the stack:

```bash
RESTART_POLICY=always docker compose up --detach
```

A committed `.env.example` lists the available variables; copy it to `.env` and
edit it as needed. `.env` supports `${VAR}` interpolation but does not run shell
commands, so values such as `$(id -u)` must be resolved before writing the file.

**Verify all services are running:**
```bash
docker compose ps
```

All long-running containers should show status "Up"; the one-shot `node-ownership`
task should show "Exited (0)". If any services failed to start, check the logs:
```bash
docker compose logs <service-name>
```

### Step 4: Configure the Concordium Wallet

1. **Install the Concordium Wallet for Web** from the [Chrome Web Store](https://chromewebstore.google.com/detail/concordium-wallet/mnnkpffndmickbiakofclnpoiajlegmg)

2. **Configure the custom network BEFORE setting up your seed phrase:**

![Wallet Network Config](doc-images/network-switch.png)

   - Node Address: `http://localhost`
   - Node Port: `20100`
   - Wallet Proxy: `http://localhost:7013`
   - CCDscan URL: `http://localhost:7016`

![Wallet Network Config](doc-images/wallet-config.png)

3. **Complete wallet setup** by creating your seed phrase

### Step 5: Request an Identity and Create an Account

1. In the wallet, request an ID from the test identity provider (it's the only one available)
2. Once your identity is approved, create an account
3. Your account will initially have 0 CCD

### Step 6: Fund Your Account

To receive test CCD tokens:
1. Click the **Activity** icon in your newly created account
2. Click **Request CCD**
3. You'll receive 20,000 CCD (the default drop amount)

![Activity Icon](doc-images/Activity-Icon.png)
![Request CCD](doc-images/Request%20CCD.png)

## Creating PLT Tokens

You can create custom PLT (Protocol-Level Tokens) tokens using the provided script:

```bash
./make-plts.sh
```

The script will prompt you for:
- **Token ID**: Unique identifier for your token
- **Token Name**: Display name
- **Token Description**: Brief description
- **Number of Decimals**: Precision (e.g., 6 for micro-units)
- **Initial Supply**: Starting token amount
- **Governance Address**: Copy this from your wallet account

**Token Configuration:**
- PLTs are created with a deny list (but no allow list)
- Minting and burning capabilities are enabled
- Token metadata files are stored in `webserver/metadata/`
- You can customize token icons using the PNG files in `webserver/images/`

## Useful Commands

### Managing the Localnet

```bash
# Stop all services
docker compose down

# Stop and remove all data (fresh start)
docker compose down -v

# View logs from all services
docker compose logs -f

# View logs from a specific service
docker compose logs -f local-node

# Restart services
docker compose restart
```

### Accessing Services

- **CCDScan Explorer**: http://localhost:7016
- **Wallet Proxy**: http://localhost:7013
- **Node Collector Backend**: http://localhost:7014
- **pgAdmin**: http://localhost:8432 (user: `test@company.com`, password: `password`)
- **Token Metadata Server**: http://localhost:7020
- **Node GRPC**: http://localhost:20100
- **ZK (zero knowledge) Verifier Backend**: http://localhost:7017
- **ZK (zero knowledge) Proof Explorer Frontend**: http://localhost:7018
- **External Wallet Evidence Bridge (opt-in test fixture)**: http://localhost:7022 (enable via `docker compose --profile external-wallet-verifier up --detach`; see [`external-wallet-verifier/README.md`](external-wallet-verifier/README.md))

All HTTP services above are published through the `webserver` service, which also
serves the token metadata and images directly. The same URLs work with the host's
LAN IP in place of `localhost`; `webserver` rewrites advertised `localhost` URLs
in responses to whichever host the client used, so nothing needs to be regenerated
when the laptop's IP changes. The node's gRPC (`20100`) and P2P (`8169`) ports are
published directly. The reverse proxy config lives in `nginx/conf.d/default.conf`
and `nginx/snippets/`.

### Source Code of Services

- **Blockchain Node & node collector**: [source code](https://github.com/Concordium/concordium-node)
- **CCDScan Explorer**: [source code](https://github.com/Concordium/concordium-scan)
- **Wallet Proxy**: [source code](https://github.com/Concordium/concordium-wallet-proxy)
- **ZK (zero knowledge) Verifier Backend**: [source code](https://github.com/Concordium/concordium-web3id/tree/main/services/web3id-verifier)
- **ZK (zero knowledge) Proof Explorer Frontend**: [source code](https://github.com/Concordium/concordium-web3id/tree/main/test-tools/proof-explorer)

## Troubleshooting

### Services won't start
```bash
# Check which containers are running
docker compose ps -a

# Check logs for errors
docker compose logs
```

### PostgreSQL errors
```bash
# Restart with clean database
docker compose down -v
docker compose up --detach
```

### Platform warnings on Apple Silicon
Warnings like `The requested image's platform (linux/amd64) does not match` are normal and can be ignored if Rosetta is enabled in Docker Desktop.

## Development Tips

- The node data is stored in `./local-node/` and persists between restarts
- Database data is stored in `./localccd-postgres/data` and persists between restarts
- You can edit token metadata files in `webserver/metadata/` while the services are running
- CCDScan may take a few moments to sync after startup

### pgadmin

Although pgadmin is automatically configured with a server group `Local CCD Stack` containing the `localccd-postgres` server,
the first time you access it you will need to enter the password (default `password`).
![pgadmin password entry](doc-images/pgadmin-password-entry.png)


Enjoy building on Concordium! 🚀
