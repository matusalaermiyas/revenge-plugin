(function () {
    "use strict";

    const { patcher, metro, storage, plugin, logger } = vendetta;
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

    // TEMP diagnostics: what the plugin saw, shown from the settings screen.
    const diag = { hadSessionAtLoad: null, forcedReconnect: null, opsSent: [], identifyBefore: null, identifyAfter: null };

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
                if (diag.opsSent.length < 20) diag.opsSent.push(op);
                if (op === IDENTIFY_OP) {
                    diag.identifyBefore = data?.properties ? { ...data.properties } : Object.keys(data ?? {});
                }
                if (op === IDENTIFY_OP && data?.properties) {
                    spoofProperties(data.properties);
                    diag.identifyAfter = { ...data.properties };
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

        // Android's fast connect identifies natively, bypassing `send`, so reconnect once
        // and force an identify from JS that the `send` patch can rewrite.
        const reidentify = () => {
            try {
                forceIdentify = true;
                socket.close();
                socket.connect();
                diag.forcedReconnect = "ok";
            } catch (e) {
                forceIdentify = false;
                diag.forcedReconnect = String(e);
                logger.error("Failed to reconnect gateway", e);
                showToast("Spoof Device: restart Discord to apply");
            }
        };

        const established = socket.isSessionEstablished?.() ?? Boolean(socket.sessionId);
        diag.hadSessionAtLoad = established;
        if (established) {
            reidentify();
            return;
        }

        // Not connected yet: wait for the native identify to finish, then redo it.
        const onOpen = () => {
            FluxDispatcher.unsubscribe("CONNECTION_OPEN", onOpen);
            unsubscribeOpen = null;
            if (!diag.identifyAfter) reidentify();
        };
        FluxDispatcher.subscribe("CONNECTION_OPEN", onOpen);
        unsubscribeOpen = () => FluxDispatcher.unsubscribe("CONNECTION_OPEN", onOpen);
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
        const diagRow = React.createElement(FormRow, {
            key: "diag",
            label: "Diagnostics",
            onPress: () =>
                vendetta.ui.alerts.showConfirmationAlert({
                    title: "Spoof Device diagnostics",
                    content: JSON.stringify(diag, null, 1),
                    confirmText: "Close",
                }),
        });

        return React.createElement(
            FormSection,
            { title: "Show me as" },
            [diagRow].concat(Object.entries(PLATFORMS).map(([key, { label }]) => {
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
            })),
        );
    }

    return { onLoad, onUnload, settings: Settings };
})()
