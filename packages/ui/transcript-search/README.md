# Authorized transcript search · D-083

This module will provide a working thread-search view for an already-authorized transcript. The host selects the viewer/workspace/thread/authorization revision and supplies a scoped history loader. The search text does not reach that loader. A result is a local message identifier and UTF-16 range, not a grant or a deep link.

Keep counts honest: the component distinguishes loaded matches from matches in the complete bounded history. Changing access or connection invalidates pending reads and clears rendered history; per-thread query memory is bounded to the same viewer and authorization scope. The UI will expose a labeled search field, next/previous controls, selected text highlight, Mod+F, Enter/Shift+Enter and Escape focus restoration.

No provider, account, source transcript, browser extension, framework change, shared wire or authority work. The preview will use synthetic fixture data only. Full history pagination, production authentication and platform acceptance are separate review gates.
