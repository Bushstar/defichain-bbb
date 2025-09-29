import zmq from "zeromq";
import Client from 'bitcoin-core';
import config from './config.js';

const ZMQ_TOPIC = "hashblock";
const ZMQ_ADDR = config.zmqAddress;
const DUST_THRESHOLD = 0.00000546;
const SATS = 1e8;
const SAFETY_SATS = 2;

let running = false;

let pendingOutgoingSats = 0;
const pendingTxs = new Map();
const satsToDecimalString = (sats) => (sats / SATS).toFixed(8);

function createRpcClient() {
    return new Client({
        host: `http://${config.ip}:${config.port}`,
        username: config.username,
        password: config.password,
        timeout: 30000
    });
}

async function settlePending(client) {
    if (pendingTxs.size === 0) {
        return;
    }

    for (const [txid, info] of Array.from(pendingTxs.entries())) {
        try {
            const txInfo = await client.command("gettransaction", txid);
            const conf = Number(txInfo.confirmations || 0);
            if (conf > 0) {
                pendingOutgoingSats = Math.max(0, pendingOutgoingSats - info.amountSats);
                pendingTxs.delete(txid);
                console.log(`Pending tx ${txid} confirmed. Released ${satsToDecimalString(info.amountSats)} sats. pendingOutgoingSats: ${satsToDecimalString(pendingOutgoingSats)}`);
            }
        } catch (err) {
            console.log(`Could not fetch transaction ${txid}:`, err);
        }
    }
}

async function handleBlock(client, blockHash) {
    console.log(`Processing block ${blockHash}`);

    await settlePending(client);

    try {
        const res = await client.command("getpoolpair", "DUSD-DFI");
        const entries = Object.values(res);
        if (entries.length === 0) {
            console.error("No poolpair data returned.");
            return;
        }

        const pool = entries[0];
        const reserveA = Number(pool.reserveA);
        const reserveB = Number(pool.reserveB);

        if (reserveA === 0) {
            console.error("Invalid reserve values:", pool.reserveA);
            return;
        }

        const ratio = Math.floor(reserveB / reserveA);
        console.log("DFI/DUSD ratio:", ratio);

        const availablePart = 0.36;
        let toBurn = 0;
        if (ratio < 2) {
            toBurn = availablePart;
        } else if (ratio < 3) {
            toBurn = availablePart * 0.75;
        } else if (ratio < 4) {
            toBurn = availablePart * 0.5;
        }
        console.log("toBurn fraction:", satsToDecimalString(toBurn));

        const accountArr = await client.command("getaccount", config.account);

        if (!Array.isArray(accountArr) || accountArr.length === 0) {
            console.log("getaccount returned no balances.");
            return;
        }

        const dfiEntry = accountArr.find(
            (e) => typeof e === "string" && e.trim().toUpperCase().endsWith("@DFI")
        );

        if (!dfiEntry) {
            console.log("No DFI balance entry found in account.");
            return;
        }

        const balance = parseFloat(dfiEntry.split("@")[0]);

        if (balance <= 0) {
            console.error("No DFI balance to act on.");
            return;
        }

        const balanceSats = Math.floor(balance * SATS);
        const pendingSats = Math.floor(pendingOutgoingSats);

        let effectiveBalanceSats = Math.max(0, balanceSats - pendingSats - SAFETY_SATS);
        console.log(`balanceSats: ${satsToDecimalString(balanceSats)}, pendingSats: ${satsToDecimalString(pendingSats)}, effectiveBalanceSats: ${satsToDecimalString(effectiveBalanceSats)}`);

        const toBurnFraction = toBurn;
        const burnSats = Math.floor(effectiveBalanceSats * toBurnFraction);
        const cfSats = effectiveBalanceSats - burnSats;
        console.log(`burnSats: ${satsToDecimalString(burnSats)}, cfSats: ${satsToDecimalString(cfSats)}`);

        if (cfSats > Math.floor(DUST_THRESHOLD * SATS)) {
            const payObj = {};
            payObj[config.communityAddress] = `${satsToDecimalString(cfSats)}@DFI`;
            console.log("accounttoaccount:", payObj);

            try {
                const resSend = await client.command("accounttoaccount", config.account, payObj);
                console.log("accounttoaccount result:", resSend);

                const txid = String(resSend);
                pendingTxs.set(txid, { amountSats: cfSats });
                pendingOutgoingSats += cfSats;
                console.log(`Marked ${satsToDecimalString(cfSats)} DFI as pending (tx ${txid}), pendingOutgoingSats: ${satsToDecimalString(pendingOutgoingSats)}`);
            } catch (err) {
                console.error("accounttoaccount failed:", err);
                return;
            }
        }

        if (burnSats > Math.floor(DUST_THRESHOLD * SATS)) {
            const swapParams = {
                from: config.account,
                tokenFrom: "DFI",
                amountFrom: Number(satsToDecimalString(burnSats)),
                to: config.burnAddress,
                tokenTo: "DUSD",
            };
            console.log("compositeswap:", swapParams);

            try {
                const swapRes = await client.command("compositeswap", swapParams);
                console.log("compositeswap result:", swapRes);

                const txid = String(swapRes);
                pendingTxs.set(txid, { amountSats: burnSats });
                pendingOutgoingSats += burnSats;
                console.log(`Marked ${burnSats} DFI as pending (swap tx ${txid}), pendingOutgoingSats: ${satsToDecimalString(pendingOutgoingSats)}`);
            } catch (err) {
                console.error("compositeswap failed:", err);
            }
        }

        console.log(`Finished processing block ${blockHash}.`);
    } catch (err) {
        console.error("Error during block processing:", err);
    }
}

async function main() {
    const client = createRpcClient();

    const sock = new zmq.Subscriber();
    try {
        await sock.connect(ZMQ_ADDR);
        sock.subscribe(ZMQ_TOPIC);
        console.log(`Connected to ZMQ at ${ZMQ_ADDR}. Subscribed to topic "${ZMQ_TOPIC}"`);
    } catch (err) {
        console.error("Failed to connect to ZMQ:", err);
        process.exit(1);
    }

    try {
        for await (const [topicBuf, msgBuf] of sock) {
            try {
                const topic = topicBuf.toString();
                if (topic !== ZMQ_TOPIC) {
                    continue;
                }

                const blockHash = msgBuf.toString("hex");

                if (running) {
                    console.log(`Skipping block ${blockHash} — run already in progress.`);
                    continue;
                }

                running = true;
                try {
                    await handleBlock(client, blockHash);
                } catch (handleErr) {
                    console.error("Error handling block:", handleErr);
                } finally {
                    running = false;
                }
            } catch (iterErr) {
                console.error("Error handling ZMQ message:", iterErr);
            }
        }
    } catch (outerErr) {
        console.error("ZMQ listen loop failed:", outerErr);
        process.exit(1);
    }
}

process.on("SIGINT", () => {
    console.log("Interrupted, exiting.");
    process.exit(0);
});

main().catch((e) => {
    console.error("Fatal error:", e);
    process.exit(1);
});
