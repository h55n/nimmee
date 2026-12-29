# Protected private computer control

`createComputerControl` binds one broker to a workspace, host, computer, volume and assigned agent. Give consumers the `client` half only. Keep the `lifecycle` half, verifier and driver inside the trusted host. No IPC or HTTP endpoint is installed by this module.

- The host resolves a live session and permission for each operation. It must connect revocation, disconnection and reset events to the lifecycle methods. A ticket selects a volume and generation. It is not an authorization credential.
- Taking control changes generation immediately, stops the agent and model-visible observation, waits for accepted work to settle and drains input before granting a human session. Release by that session, or a fresh session for the same person after disconnect, follows the same drain sequence. An old ticket cannot reach the driver. The broker rejects, rather than queues, concurrent input.
- Driver operations must acknowledge actual completion explicitly. An input acknowledgement must carry the exact volume and generation. The driver must not queue untracked work or expose an alternate input/capture route. `input_unknown` means the host must reconcile before issuing any further remote effect. The broker never retries it itself.
- Capture is unavailable to agents while draining, human-held, locked or closed. A frame that resolves after fencing or losing access is discarded; the returned byte array is copied. Human viewing and protected sign-in UI require a separate reviewed path.
- Use a new authority-selected volume incarnation on reset or process replacement so old tickets cannot be accepted by a replacement broker. This component does not implement host enrollment, key management, native screen access, zoom mapping or the desktop app.

Run with Node 24 after the root install:

```sh
npm test
node --test apps/local/computer-control/control.test.ts
node apps/local/computer-control/bench.ts
```

The focused suite uses the actual broker with a synthetic driver and verifies deliberate delays, stale input, scope mismatches, late protected frames, receipts, revocation and expiry. The benchmark measures admission and immediate acknowledgement only; it is not native-device or video latency. No real hardware, browser control service, user data or external effects are required.
