# Rust backend

28 December 2026. Linux starts the Rust server from the desktop binary. Both standalone wire tests and the app use the same Rust transport. Only the test driver selects the scripted agent. The original JS sources remain available for comparison. See [README](../README.md) for launch and test commands.

Telegram pairing, polling, progress, approvals and agent screenshot delivery run in Rust. The JS version remains a test reference.

The port still differs from JS. OpenCode uses the agent’s selected model without benchmark-based switching. Search uses direct queries and snippets. The activity log covers permission decisions. Orbit’s godmode setting is independent of fastagent’s own setting. The Claude helper needs the JS files and SDK in the checkout.
