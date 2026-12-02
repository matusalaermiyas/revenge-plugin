(function () {
    "use strict";

    const { patcher, metro, storage, plugin, logger } = vendetta;
    const { findByStoreName } = metro;
    const { React } = metro.common;
    const { showToast } = vendetta.ui.toasts;
    const { Forms } = vendetta.ui.components;

    // Values Discord reads from the identify payload to pick the status icon.
    const PLATFORMS = {
        desktop: { label: "Desktop", browser: "Discord Client", os: "Windows" },
        web: { label: "Web", browser: "Discord Web", os: "Windows" },
    };

    const IDENTIFY_OP = 2;

    plugin.storage.platform ??= "desktop";

    let unpatch;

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
            unpatch = patcher.before("send", socket, (args) => {
                const [op, data] = args;
                if (op === IDENTIFY_OP && data?.properties) spoofProperties(data.properties);
            });
        } catch (e) {
            logger.error("Failed to patch gateway send", e);
            showToast("Spoof Device: failed to hook gateway");
            return;
        }

        // If the session already identified before the plugin loaded, a restart is needed.
        if (socket.sessionId) {
            showToast("Spoof Device: restart Discord to apply");
        }
    }

    function onUnload() {
        unpatch?.();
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
