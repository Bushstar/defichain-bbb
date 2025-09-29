# DeFiChain Burn-n-Buy Bot

This project listens to new blocks from a DeFiChain node via **ZeroMQ** (`zmqpubhashblock`) and automatically performs balance distribution logic on each block.
It calculates a ratio from the `getpoolpair DUSD-DFI` RPC, decides what portion of your balance to send to the Community Fund, and what portion (if any) to burn via `compositeswap`.

---

## Setup

1. **Clone the repo** and install dependencies:

   ```bash
   npm install
   ```

2. **Configure your node connection** by editing `src/config.js`. Example:

   ```js
   export default {
     ip: "127.0.0.1",
     port: 8554,
     username: "rpcuser",
     password: "rpcpassword",
     account: "df1q0ulwgygkg0lwk5aaqfkmkx7jrvf4zymj0yyfef",          // BBB
     communityAddress: "df1q0ulwgygkg0lwk5aaqfkmkx7jrvf4zymj0yyfef", // CF
     burnAddress: "8defichainBurnAddressXXXXXXXdRQkSm",              // Burn
     zmqAddress: "tcp://127.0.0.1:28332"
   };
   ```

3. **Enable ZMQ in your `defi.conf`:**

   Add the following line and restart your `defid`:

   ```
   zmqpubhashblock=tcp://127.0.0.1:28332
   ```

   Adjust the port if you change it in `config.js`.

---

## Running

Start the processor with:

```bash
npm start
```

This will run `node ./src/index.js`, connect to your DeFiChain node, and subscribe to block events.

---

## Notes

* Designed to handle bursts of blocks: skips processing if a run is already in progress.
* Tracks pending outgoing transactions in-process to avoid trying to spend funds already spent in the mempool.
* Tested and verified with **Node.js v22.15.0**.

---

## Disclaimer

This code interacts with live funds. Use at your own risk.
