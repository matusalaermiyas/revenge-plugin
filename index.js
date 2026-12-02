(function () {
    "use strict";

    const { patcher, metro, plugin, logger } = vendetta;
    const { findByStoreName } = metro;
    const { React, FluxDispatcher } = metro.common;
    const { showToast } = vendetta.ui.toasts;
    const { Forms } = vendetta.ui.components;

    // Values Discord reads from the identify payload to pick the status icon.
    const PLATFORMS = {
        desktop: { label: "Desktop", browser: "Discord Client", os: "Windows" },
        web: { label: "Web", browser: "Discord Web", os: "Windows" },
    };

    const IDENTIFY_OP = 2;

    plugin.storage.platform ??= "desktop";

    const unpatches = [];
    // Set when the next connect must send a fresh identify instead of resuming.
    let forceIdentify = false;
    let unsubscribeOpen = null;
    // Whether the latest identify was rewritten, and the session it produced.
    let identifySpoofed = false;
    let spoofedSessionId = null;
    // Consecutive reconnects that did not yield a spoofed session; capped to avoid a loop.
    let failedRetries = 0;
    const MAX_RETRIES = 2;

    function spoofProperties(properties) {
        const target = PLATFORMS[plugin.storage.platform] ?? PLATFORMS.desktop;
        properties.browser = target.browser;
        properties.os = target.os;
        // Older payloads used $-prefixed keys.
        if ("$browser" in properties) properties.$browser = target.browser;
        if ("$os" in properties) properties.$os = target.os;
    }

    function onLoad() {
        const GatewayConnectionStore = findByStoreName("GatewayConnectionStore");
        const socket = GatewayConnectionStore?.getSocket?.();
        if (!socket || typeof socket.send !== "function") {
            logger.error("Gateway socket not found; spoofing is disabled.");
            showToast("Spoof Device: gateway socket not found");
            return;
        }

        // On Android `send` is an own property of the socket instance, not on its prototype.
        try {
            unpatches.push(patcher.before("send", socket, (args) => {
                const [op, data] = args;
                if (op === IDENTIFY_OP && data?.properties) {
                    spoofProperties(data.properties);
                    identifySpoofed = true;
                }
            }));
            // A resume keeps the original session's properties, so force one fresh identify.
            unpatches.push(patcher.instead("_doResumeOrIdentify", socket, function (args, orig) {
                if (!forceIdentify) return orig.apply(this, args);
                forceIdentify = false;
                return this._doIdentify();
            }));
        } catch (e) {
            logger.error("Failed to patch gateway send", e);
            showToast("Spoof Device: failed to hook gateway");
            return;
        }

        // Android's fast connect identifies natively, bypassing `send`, so reconnect
        // and force an identify from JS that the `send` patch can rewrite.
        const reidentify = () => {
            try {
                forceIdentify = true;
                socket.close();
                socket.connect();
            } catch (e) {
                forceIdentify = false;
                logger.error("Failed to reconnect gateway", e);
                showToast("Spoof Device: restart Discord to apply");
            }
        };

        // Runs for every new session, including fresh logins later in the app's life.
        const onOpen = () => {
            if (identifySpoofed) {
                identifySpoofed = false;
                spoofedSessionId = socket.sessionId;
                failedRetries = 0;
                return;
            }
            // Same session as the spoofed one (e.g. a resume): nothing to do.
            if (socket.sessionId && socket.sessionId === spoofedSessionId) return;

            if (failedRetries >= MAX_RETRIES) {
                if (failedRetries === MAX_RETRIES) {
                    failedRetries++;
                    logger.error("Identify was not rewritten after retries; giving up.");
                    showToast("Spoof Device: could not apply, restart Discord");
                }
                return;
            }
            failedRetries++;
            reidentify();
        };
        FluxDispatcher.subscribe("CONNECTION_OPEN", onOpen);
        unsubscribeOpen = () => FluxDispatcher.unsubscribe("CONNECTION_OPEN", onOpen);

        // Already connected at load: the current session came from the native identify.
        const established = socket.isSessionEstablished?.() ?? Boolean(socket.sessionId);
        if (established) onOpen();
    }

    function onUnload() {
        unsubscribeOpen?.();
        unsubscribeOpen = null;
        unpatches.forEach((u) => u());
        unpatches.length = 0;
    }

    function Settings() {
        vendetta.storage.useProxy(plugin.storage);
        const { FormSection, FormRow, FormRadioRow } = Forms;
        return React.createElement(
            FormSection,
            { title: "Show me as" },
            Object.entries(PLATFORMS).map(([key, { label }]) => {
                const selected = plugin.storage.platform === key;
                // Fall back to a plain row with a check mark if Discord drops FormRadioRow.
                return React.createElement(FormRadioRow ?? FormRow, {
                    key,
                    label: FormRadioRow || !selected ? label : `${label}  ✓`,
                    selected,
                    onPress: () => {
                        plugin.storage.platform = key;
                        showToast("Restart Discord to apply");
                    },
                });
            }),
        );
    }

    return { onLoad, onUnload, settings: Settings };
})()
